import { randomUUID } from 'crypto';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

// The agent budget is read before a run and spent as it goes, so every run
// started at the same moment saw the same remaining budget: several chats in
// parallel each ran up to the full allowance. Capping the
// runs in flight per organisation bounds that overshoot; the in-run check
// every few steps stops each of them.
export const AGENT_RUNS_PER_ORG = 2;
// A run holds its slot as a lease that it renews while it is answering. A
// process that dies (a server lost, an out-of-memory kill) stops renewing,
// and its slot is free again when the lease runs out. The slots used to be
// one counter with one expiry for the organisation, pushed out by every new
// run: a slot left by a dead process stayed taken for as long as the customer
// kept using the assistant, and after two of them every message was refused
// as "already answering in another chat".
export const AGENT_RUN_LEASE_MS = 90_000;
const RENEW_MS = 30_000;
// Longer than any run (25 steps, 120 s: agent-budget.ts): a run that hangs in
// a living process stops renewing after this and gives its slot back too.
export const AGENT_RUN_MAX_HOLD_MS = 600_000;
const FAR = Number.MAX_SAFE_INTEGER;

// One script, so runs arriving together cannot each count the others: ended
// leases are dropped, the live ones counted, and the new one added only when
// there is room. KEYS[1] the organisation's leases; ARGV: now, the lease's
// end, the runs allowed, the run, the key's lifetime in ms.
export const TAKE_AGENT_RUN = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`;

const take = async (key: string, run: string, now: number) => {
  // The in-memory stand-in used without REDIS_URL runs no scripts; it is one
  // process, so the steps one after another are enough there.
  if (typeof (ioRedis as { eval?: unknown }).eval !== 'function') {
    await ioRedis.zremrangebyscore(key, 0, now);
    if ((await ioRedis.zrangebyscore(key, now, FAR)).length >= AGENT_RUNS_PER_ORG) {
      return false;
    }
    await ioRedis.zadd(key, now + AGENT_RUN_LEASE_MS, run);
    await ioRedis.expire(key, AGENT_RUN_MAX_HOLD_MS / 1000);
    return true;
  }
  const taken = await ioRedis.eval(
    TAKE_AGENT_RUN,
    1,
    key,
    String(now),
    String(now + AGENT_RUN_LEASE_MS),
    String(AGENT_RUNS_PER_ORG),
    run,
    // Housekeeping only: an organisation that stops using the assistant
    // leaves no key behind.
    String(AGENT_RUN_MAX_HOLD_MS)
  );
  return Number(taken) === 1;
};

// CopilotKit's single-route envelope ({ method, params, body }): agent/run is
// a reply and agent/suggest asks the model for suggestions; info and
// agent/connect read metadata and call no model.
const GENERATING_METHODS = ['agent/run', 'agent/suggest'];

export const isAgentGeneration = (body: unknown) => {
  const method = (body as { method?: unknown } | undefined)?.method;
  return typeof method === 'string' && GENERATING_METHODS.includes(method);
};

// The runtime keeps every thread's events in one process-wide store, and
// without CopilotKit Intelligence a thread id is the only key to it: any
// signed-in caller holding another organisation's id could connect to that
// chat, continue it or stop it, and the threads/* resource methods read it.
// The agent route answers only these methods, and the ones naming a thread
// are checked against the thread's owner in Mastra memory first.
const AGENT_ROUTE_METHODS = ['info', 'agent/run', 'agent/connect', 'agent/stop', 'agent/suggest'];

export const agentRouteRequest = (
  body: unknown
): { allowed: boolean; threadId?: string } => {
  const { method, params, body: inner } = (body || {}) as {
    method?: unknown;
    params?: { threadId?: unknown };
    body?: { threadId?: unknown };
  };
  if (typeof method !== 'string' || !AGENT_ROUTE_METHODS.includes(method)) {
    return { allowed: false };
  }
  // agent/stop names the thread in params, run and connect in the body.
  const threadId = method === 'agent/stop' ? params?.threadId : inner?.threadId;
  return {
    allowed: true,
    ...(typeof threadId === 'string' && threadId ? { threadId } : {}),
  };
};

export const takeAgentRunSlot = async (
  orgId: string
): Promise<(() => Promise<void>) | null> => {
  // Members are runs, scores the time each lease ends.
  const key = `agent-run-leases:${orgId}`;
  const run = randomUUID();
  const started = Date.now();
  if (!(await take(key, run, started))) {
    return null;
  }
  let released = false;
  const renew = setInterval(() => {
    if (released || Date.now() - started >= AGENT_RUN_MAX_HOLD_MS) {
      clearInterval(renew);
      return;
    }
    ioRedis
      .zadd(key, Date.now() + AGENT_RUN_LEASE_MS, run)
      .catch((): undefined => undefined);
  }, RENEW_MS);
  renew.unref?.();
  return async () => {
    if (released) return;
    released = true;
    clearInterval(renew);
    await ioRedis.zrem(key, run);
  };
};
