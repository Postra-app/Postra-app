jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

import { PostsService } from './posts.service';

// A post whose workflow could not be started (Temporal unreachable for a
// moment) is saved and shown as scheduled, and goes out only when the hourly
// sweep for missed posts finds it after its time. The failure itself was
// swallowed without a word, so nothing told an operator why a post was late.
const build = (start: jest.Mock, repository: object = {}) => {
  const raw = {
    workflow: {
      list: () => (async function* () {})(),
      start,
    },
  };
  const temporal = { client: { getRawClient: () => raw, getWorkflowHandle: jest.fn() } };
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
