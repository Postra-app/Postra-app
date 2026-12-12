jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => {
  delete process.env.REDIS_URL;
  return jest.requireActual('@gitroom/nestjs-libraries/redis/redis.service');
});

import { Logger } from '@nestjs/common';
import { PostActivity } from './post.activity';

// The missing-post sweep loads the overdue QUEUE posts once, then starts a
// workflow for each. A post its own workflow published (or a customer
// deleted) in the meantime got a new run, and the workflow marks a post that
// is no longer in QUEUE as ERROR "Already posted": a published post shown as
// failed.
describe('missing-post sweep', () => {
  it('starts a workflow only for posts still waiting in the queue', async () => {
    const post = (id: string) => ({
      id,
      organizationId: 'o1',
      integration: { providerIdentifier: 'mastodon' },
    });
    const states: Record<string, { state: string } | null> = {
      waiting: { state: 'QUEUE' },
      published: { state: 'PUBLISHED' },
      deleted: null,
    };
    const signalWithStart = jest.fn().mockResolvedValue(undefined);
    const activity = Object.create(PostActivity.prototype) as any;
    Object.assign(activity, {
      _postService: {
        searchForMissingThreeHoursPosts: jest
          .fn()
          .mockResolvedValue([post('waiting'), post('published'), post('deleted')]),
        getCurrentState: jest.fn(async (id: string) => states[id]),
      },
      _temporalService: { client: { getRawClient: () => ({ workflow: { signalWithStart } }) } },
    });

    await activity.searchForMissingThreeHoursPosts();

    expect(signalWithStart).toHaveBeenCalledTimes(1);
    expect(signalWithStart.mock.calls[0][1].workflowId).toBe('post_waiting');
  });

  // A run whose activity sits on a queue no worker reads is not woken by a
  // signal: the post stayed "scheduled" past its time while the sweep
  // signalled it. Such a run is replaced by one on the channel's queue.
  const sweep = (pendingActivities: object[], status = 'RUNNING') => {
    const signalWithStart = jest.fn().mockResolvedValue(undefined);
    const start = jest.fn().mockResolvedValue(undefined);
    const describe = jest.fn().mockResolvedValue({ status: { name: status }, raw: { pendingActivities } });
    const activity = Object.create(PostActivity.prototype) as any;
    Object.assign(activity, {
      _postService: {
        searchForMissingThreeHoursPosts: jest.fn().mockResolvedValue([
          { id: 'late', organizationId: 'o1', integration: { providerIdentifier: 'instagram-standalone' } },
        ]),
        getCurrentState: jest.fn().mockResolvedValue({ state: 'QUEUE' }),
      },
      _temporalService: {
        client: { getRawClient: () => ({ workflow: { signalWithStart, start, getHandle: () => ({ describe }) } }) },
      },
    });
    return { activity, signalWithStart, start };
  };
  const minutesAgo = (minutes: number) => ({ seconds: Math.floor((Date.now() - minutes * 60_000) / 1000) });

  it('starts again a run whose activity no worker ever took', async () => {
    const error = jest.spyOn(Logger, 'error').mockImplementation(() => undefined);
    const { activity, signalWithStart, start } = sweep([{ state: 1, scheduledTime: minutesAgo(32) }]);
    await activity.searchForMissingThreeHoursPosts();
    expect(signalWithStart).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0][1]).toMatchObject({
      workflowId: 'post_late',
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      args: [{ taskQueue: 'instagram', postId: 'late', organizationId: 'o1' }],
    });
    expect(error.mock.calls.flat().join(' ')).toContain('late');
    error.mockRestore();
  });

  it.each([
    ['is publishing', [{ state: 2, scheduledTime: minutesAgo(32), lastStartedTime: minutesAgo(31) }]],
    ['waits for its next attempt', [{ state: 1, scheduledTime: minutesAgo(32), lastStartedTime: minutesAgo(20) }]],
    ['was scheduled a moment ago', [{ state: 1, scheduledTime: minutesAgo(3) }]],
    ['has nothing pending', []],
  ])('only signals a run that %s', async (_name, pending) => {
    const { activity, signalWithStart, start } = sweep(pending);
    await activity.searchForMissingThreeHoursPosts();
    expect(start).not.toHaveBeenCalled();
    expect(signalWithStart).toHaveBeenCalledTimes(1);
    expect(signalWithStart.mock.calls[0][1]).toMatchObject({
      workflowId: 'post_late',
      workflowIdConflictPolicy: 'USE_EXISTING',
      args: [{ taskQueue: 'instagram' }],
    });
  });
});
