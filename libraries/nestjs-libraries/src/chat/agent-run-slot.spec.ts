// Sorted sets as Redis keeps them: member -> score.
const sets = new Map<string, Map<string, number>>();
const set = (k: string) => sets.get(k) ?? sets.set(k, new Map()).get(k)!;
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    zadd: jest.fn(async (k: string, score: number, member: string) => {
      set(k).set(member, score);
      return 1;
    }),
    zrem: jest.fn(async (k: string, member: string) => (set(k).delete(member) ? 1 : 0)),
    zremrangebyscore: jest.fn(async (k: string, min: number, max: number) => {
      for (const [m, score] of set(k)) if (score >= min && score <= max) set(k).delete(m);
      return 0;
    }),
    zrangebyscore: jest.fn(async (k: string, min: number, max: number) =>
      [...set(k)].filter(([, score]) => score >= min && score <= max).map(([m]) => m)
    ),
    expire: jest.fn(async () => 1),
    // TAKE_AGENT_RUN as Redis runs it: in one step.
    eval: jest.fn(async (_script: string, _keys: number, k: string, now: string, ends: string, allowed: string, member: string) => {
      for (const [m, score] of set(k)) if (score <= Number(now)) set(k).delete(m);
      if (set(k).size >= Number(allowed)) return 0;
      set(k).set(member, Number(ends));
      return 1;
    }),
  },
}));

import {
  AGENT_RUN_LEASE_MS,
  AGENT_RUN_MAX_HOLD_MS,
  AGENT_RUNS_PER_ORG,
  agentRouteRequest,
  isAgentGeneration,
  takeAgentRunSlot,
} from './agent-run-slot';

const KEY = 'agent-run-leases:org-1';
const live = () => [...set(KEY).values()].filter((ends) => ends > Date.now()).length;

// Parallel agent chats each passed the budget check and together
// ran past the organisation's allowance.
describe('agent runs in flight per organisation', () => {
  beforeEach(() => {
    sets.clear();
    jest.useFakeTimers({ now: new Date('2026-12-25T12:00:00Z') });
  });
  afterEach(() => jest.useRealTimers());

  it(`allows ${AGENT_RUNS_PER_ORG} at once and refuses the next`, async () => {
    const slots = [];
    for (let i = 0; i <= AGENT_RUNS_PER_ORG; i++) slots.push(await takeAgentRunSlot('org-1'));
    expect(slots.filter(Boolean)).toHaveLength(AGENT_RUNS_PER_ORG);
    expect(live()).toBe(AGENT_RUNS_PER_ORG);
    // Another organisation is not affected.
    expect(await takeAgentRunSlot('org-2')).not.toBeNull();
  });

  it('a finished run frees its slot once, however often it is released', async () => {
    const first = (await takeAgentRunSlot('org-1'))!;
    await takeAgentRunSlot('org-1');
    expect(await takeAgentRunSlot('org-1')).toBeNull();
    await first();
    await first();
    expect(live()).toBe(AGENT_RUNS_PER_ORG - 1);
    expect(await takeAgentRunSlot('org-1')).not.toBeNull();
  });

  it('a run that is still answering keeps its slot past the lease', async () => {
    await takeAgentRunSlot('org-1');
    await takeAgentRunSlot('org-1');
    await jest.advanceTimersByTimeAsync(AGENT_RUN_LEASE_MS * 3);
    expect(live()).toBe(AGENT_RUNS_PER_ORG);
    expect(await takeAgentRunSlot('org-1')).toBeNull();
  });

  // A server died while two answers were being written: nothing releases
  // their slots and nothing renews them. The customer keeps writing to the
  // assistant, which used to push the one expiry out each time.
  it('slots left by a process that died are free again after the lease, while the customer keeps asking', async () => {
    const dead = Date.now() + AGENT_RUN_LEASE_MS;
    set(KEY).set('run-of-a-dead-process-1', dead).set('run-of-a-dead-process-2', dead);

    expect(await takeAgentRunSlot('org-1')).toBeNull();
    await jest.advanceTimersByTimeAsync(AGENT_RUN_LEASE_MS / 2);
    expect(await takeAgentRunSlot('org-1')).toBeNull();

    await jest.advanceTimersByTimeAsync(AGENT_RUN_LEASE_MS / 2 + 1);
    const first = await takeAgentRunSlot('org-1');
    const second = await takeAgentRunSlot('org-1');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(set(KEY).has('run-of-a-dead-process-1')).toBe(false);
  });

  it('a run that hangs in a living process gives its slot back after the longest hold', async () => {
    await takeAgentRunSlot('org-1');
    await takeAgentRunSlot('org-1');
    await jest.advanceTimersByTimeAsync(AGENT_RUN_MAX_HOLD_MS + AGENT_RUN_LEASE_MS + 1);
    expect(live()).toBe(0);
    expect(await takeAgentRunSlot('org-1')).not.toBeNull();
  });

  // Each added itself, then counted: three arriving together all counted
  // three and all were refused, with two slots free.
  it('three that arrive together take the two free slots, not none', async () => {
    const slots = await Promise.all([1, 2, 3].map(() => takeAgentRunSlot('org-1')));
    expect(slots.filter(Boolean)).toHaveLength(AGENT_RUNS_PER_ORG);
    expect(live()).toBe(AGENT_RUNS_PER_ORG);
  });

  it('works on the in-memory stand-in, which runs no scripts', async () => {
    const { ioRedis } = jest.requireMock('@gitroom/nestjs-libraries/redis/redis.service');
    const script = ioRedis.eval;
    delete ioRedis.eval;
    try {
      const slots = [];
      for (let i = 0; i <= AGENT_RUNS_PER_ORG; i++) slots.push(await takeAgentRunSlot('org-1'));
      expect(slots.filter(Boolean)).toHaveLength(AGENT_RUNS_PER_ORG);
      expect(set(KEY).size).toBe(AGENT_RUNS_PER_ORG);
    } finally {
      ioRedis.eval = script;
    }
  });

  it('a refused attempt leaves nothing behind', async () => {
    await takeAgentRunSlot('org-1');
    await takeAgentRunSlot('org-1');
    expect(await takeAgentRunSlot('org-1')).toBeNull();
    expect(set(KEY).size).toBe(AGENT_RUNS_PER_ORG);
  });
});

it('only a reply or a suggestion takes a slot, not the metadata the chat loads on every page', () => {
  expect(isAgentGeneration({ method: 'agent/run', params: { agentId: 'postra' }, body: {} })).toBe(true);
  expect(isAgentGeneration({ method: 'agent/suggest', params: { agentId: 'postra' } })).toBe(true);
  expect(isAgentGeneration({ method: 'info' })).toBe(false);
  expect(isAgentGeneration({ method: 'agent/connect', params: { agentId: 'postra' } })).toBe(false);
  expect(isAgentGeneration({ method: 'agent/stop', params: { agentId: 'postra' } })).toBe(false);
  // The 1.10 GraphQL mutation is not an envelope the runtime answers any more.
  expect(isAgentGeneration({ query: 'mutation generateCopilotResponse { generateCopilotResponse(data: {}) { threadId } }' })).toBe(false);
  expect(isAgentGeneration(undefined)).toBe(false);
});

it('the agent route answers its own methods only, and names the thread each one touches', () => {
  expect(agentRouteRequest({ method: 'info' })).toEqual({ allowed: true });
  expect(agentRouteRequest({ method: 'agent/run', params: { agentId: 'postra' }, body: { threadId: 't-1' } })).toEqual({ allowed: true, threadId: 't-1' });
  expect(agentRouteRequest({ method: 'agent/connect', params: { agentId: 'postra' }, body: { threadId: 't-2' } })).toEqual({ allowed: true, threadId: 't-2' });
  expect(agentRouteRequest({ method: 'agent/stop', params: { agentId: 'postra', threadId: 't-3' } })).toEqual({ allowed: true, threadId: 't-3' });
  // The thread resource methods read the shared store directly.
  for (const method of ['resource/request', 'threads/state', 'threads/messages', 'threads/events', 'threads/list']) {
    expect(agentRouteRequest({ method, params: { threadId: 't-1' } }).allowed).toBe(false);
  }
  expect(agentRouteRequest({ query: 'mutation generateCopilotResponse { x }' }).allowed).toBe(false);
  expect(agentRouteRequest(undefined).allowed).toBe(false);
});
