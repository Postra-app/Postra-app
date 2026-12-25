jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

import { PostsService, START_RETRY_WAITS_MS } from './posts.service';

// A post whose workflow could not be started (Temporal unreachable for a
// moment) is saved and shown as scheduled, and goes out only when the hourly
// sweep for missed posts finds it after its time. The failure itself was
// swallowed without a word, so nothing told an operator why a post was late.
const build = (start: jest.Mock, repository: object = {}, getWorkflowHandle: jest.Mock = jest.fn()) => {
  const raw = {
    workflow: {
      list: () => (async function* () {})(),
      start,
    },
  };
  const temporal = { client: { getRawClient: () => raw, getWorkflowHandle } };
  const deps: any[] = [repository, {}, {}, {}, {}, {}, temporal, {}];
  return new PostsService(...(deps as [any, any, any, any, any, any, any, any]));
};

describe('starting the publish workflow', () => {
  it('a failed start is logged with the post, and the save still succeeds', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const service = build(jest.fn().mockRejectedValue(new Error('14 UNAVAILABLE: connection refused')));
    await expect(service.startWorkflow('mastodon', 'p1', 'o1', 'QUEUE')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('p1'));
    expect(error.mock.calls.flat().join(' ')).toContain('UNAVAILABLE');
    error.mockRestore();
  });

  it('a draft starts nothing', async () => {
    const start = jest.fn();
    await build(start).startWorkflow('x', 'p1', 'o1', 'DRAFT');
    expect(start).not.toHaveBeenCalled();
  });

  // A post saved by the assistant carried "post" where the platform's name
  // belongs. Temporal accepts any queue name, no worker read that one, and
  // the post stayed "scheduled" past its time.
  it('a queue that is not a platform is replaced by the channel\'s', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const start = jest.fn().mockResolvedValue(undefined);
    const getPostById = jest.fn().mockResolvedValue({ integration: { providerIdentifier: 'instagram-standalone' } });
    await build(start, { getPostById }).startWorkflow('post', 'p1', 'o1', 'QUEUE');
    expect(getPostById).toHaveBeenCalledWith('p1', 'o1');
    expect(start.mock.calls[0][1].args[0].taskQueue).toBe('instagram');
    expect(error.mock.calls.flat().join(' ')).toContain('"post" is not a publish queue');
    error.mockRestore();
  });

  it('a platform\'s queue is used as given', async () => {
    const start = jest.fn().mockResolvedValue(undefined);
    const getPostById = jest.fn();
    await build(start, { getPostById }).startWorkflow('facebook', 'p1', 'o1', 'QUEUE');
    expect(getPostById).not.toHaveBeenCalled();
    expect(start.mock.calls[0][1].args[0].taskQueue).toBe('facebook');
  });

  it('nothing starts when even the channel has no queue', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const start = jest.fn();
    await build(start, { getPostById: jest.fn().mockResolvedValue(null) }).startWorkflow('post', 'p1', 'o1', 'QUEUE');
    expect(start).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

// With Temporal unreachable for five minutes, a post saved in that time was
// answered 201 and then waited for the hourly sweep: nothing tried to start
// it again when Temporal came back a minute later.
describe('a publish workflow that could not be started', () => {
  const down = new Error('14 UNAVAILABLE: connection refused');
  const queued = () => jest.fn().mockResolvedValue({ state: 'QUEUE' });
  let error: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    error.mockRestore();
  });

  it('is started again shortly afterwards, until it starts', async () => {
    const start = jest.fn().mockRejectedValueOnce(down).mockRejectedValueOnce(down).mockResolvedValue(undefined);
    await build(start, { getCurrentState: queued() }).startWorkflow('mastodon', 'p1', 'o1', 'QUEUE');
    expect(start).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS[0]);
    expect(start).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS[1]);
    expect(start).toHaveBeenCalledTimes(3);
    expect(start.mock.calls[2][1].workflowId).toBe('post_p1');
    expect(start.mock.calls[2][1].args[0]).toEqual({ taskQueue: 'mastodon', postId: 'p1', organizationId: 'o1' });

    // It started: nothing more is tried.
    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS.reduce((a, b) => a + b, 0));
    expect(start).toHaveBeenCalledTimes(3);
  });

  it('is left to the hourly sweep after the last wait', async () => {
    const start = jest.fn().mockRejectedValue(down);
    await build(start, { getCurrentState: queued() }).startWorkflow('mastodon', 'p1', 'o1', 'QUEUE');
    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS.reduce((a, b) => a + b, 0) + 60_000);
    expect(start).toHaveBeenCalledTimes(1 + START_RETRY_WAITS_MS.length);
    expect(error.mock.calls.flat().join(' ')).toContain('the hourly sweep takes it from here');
  });

  it('is not started for a post that was deleted, published or made a draft meanwhile', async () => {
    for (const now of [null, { state: 'PUBLISHED' }, { state: 'DRAFT' }]) {
      const start = jest.fn().mockRejectedValueOnce(down).mockResolvedValue(undefined);
      await build(start, { getCurrentState: jest.fn().mockResolvedValue(now) }).startWorkflow('mastodon', 'p1', 'o1', 'QUEUE');
      await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS.reduce((a, b) => a + b, 0));
      expect(start).toHaveBeenCalledTimes(1);
    }
  });

  it('a later save of the same post replaces the retry instead of adding to it', async () => {
    const start = jest.fn().mockRejectedValueOnce(down).mockResolvedValue(undefined);
    const service = build(start, { getCurrentState: queued() });
    await service.startWorkflow('mastodon', 'p1', 'o1', 'QUEUE');
    // The customer moves the post to a draft before the retry fires.
    await service.startWorkflow('mastodon', 'p1', 'o1', 'DRAFT');
    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS.reduce((a, b) => a + b, 0));
    expect(start).toHaveBeenCalledTimes(1);
  });

  // The start reported a failure, but Temporal had taken it (the answer was
  // lost), or a later save on another server started the post. Starting again
  // replaces that run, which may be publishing at that moment.
  it('leaves alone a run that began after the failed start was sent', async () => {
    jest.setSystemTime(new Date('2026-12-25T12:00:00Z'));
    const start = jest.fn().mockRejectedValueOnce(down).mockResolvedValue(undefined);
    const describe = jest.fn().mockResolvedValue({ status: { name: 'RUNNING' }, startTime: new Date('2026-12-25T12:00:01Z') });
    const handle = jest.fn().mockResolvedValue({ describe });
    await build(start, { getCurrentState: queued() }, handle).startWorkflow('mastodon', 'p1', 'o1', 'QUEUE');
    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS.reduce((a, b) => a + b, 0));
    expect(handle).toHaveBeenCalledWith('post_p1');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('replaces a run left from before the failed start, and starts one that ended', async () => {
    for (const found of [
      { status: { name: 'RUNNING' }, startTime: new Date('2026-12-25T11:00:00Z') },
      { status: { name: 'COMPLETED' }, startTime: new Date('2026-12-25T12:00:01Z') },
    ]) {
      jest.setSystemTime(new Date('2026-12-25T12:00:00Z'));
      const start = jest.fn().mockRejectedValueOnce(down).mockResolvedValue(undefined);
      const handle = jest.fn().mockResolvedValue({ describe: jest.fn().mockResolvedValue(found) });
      await build(start, { getCurrentState: queued() }, handle).startWorkflow('mastodon', 'p1', 'o1', 'QUEUE');
      await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS[0]);
      expect(start).toHaveBeenCalledTimes(2);
    }
  });

  it('starts the post when Temporal knows no run of it', async () => {
    const start = jest.fn().mockRejectedValueOnce(down).mockResolvedValue(undefined);
    const handle = jest.fn().mockResolvedValue({ describe: jest.fn().mockRejectedValue(new Error('workflow not found')) });
    await build(start, { getCurrentState: queued() }, handle).startWorkflow('mastodon', 'p1', 'o1', 'QUEUE');
    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS[0]);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('keeps trying when the database does not answer the check either', async () => {
    const start = jest.fn().mockRejectedValueOnce(down).mockResolvedValue(undefined);
    const getCurrentState = jest.fn().mockRejectedValueOnce(new Error('database down')).mockResolvedValue({ state: 'QUEUE' });
    await build(start, { getCurrentState }).startWorkflow('mastodon', 'p1', 'o1', 'QUEUE');
    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS[0]);
    expect(start).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(START_RETRY_WAITS_MS[1]);
    expect(start).toHaveBeenCalledTimes(2);
  });
});
