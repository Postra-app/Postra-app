/**
 * Temporal keeps every input and output of an activity in the workflow's
 * history, readable by whoever can open the Temporal UI or a history export.
 * The workflows run here on the real activities, with the database and the
 * platform replaced, and everything that crosses between the two is collected.
 */
const recorded: { activity: string; way: 'in' | 'out' | 'failed'; value: string }[] = [];
let activity: any;

jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));
// The in-memory Redis, not whatever REDIS_URL the shell has.
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => {
  delete process.env.REDIS_URL;
  return jest.requireActual('@gitroom/nestjs-libraries/redis/redis.service');
});

jest.mock('@temporalio/workflow', () => {
  const common = jest.requireActual('@temporalio/common');
  // As Temporal does it: only JSON crosses, and an activity's error arrives as
  // the cause of an ActivityFailure.
  const call = (name: string) => async (...args: unknown[]) => {
    const note = (way: 'in' | 'out' | 'failed', value: unknown) =>
      recorded.push({ activity: name, way, value: JSON.stringify(value) ?? '' });
    note('in', args);
    try {
      const result = await activity[name](...JSON.parse(JSON.stringify(args)));
      note('out', result);
      return result === undefined ? undefined : JSON.parse(JSON.stringify(result));
    } catch (err: any) {
      note('failed', { message: err.message, details: err.details });
      throw new common.ActivityFailure('Activity task failed', name, '1', 3 as any, 'w', err);
    }
  };
  return {
    ActivityFailure: common.ActivityFailure,
    ApplicationFailure: common.ApplicationFailure,
    proxyActivities: () => new Proxy({}, { get: (_t, name: string) => call(name) }),
    defineSignal: () => 'poke',
    setHandler: (): undefined => undefined,
    sleep: () => Promise.resolve(),
    startChild: jest.fn(),
    patched: () => true,
  };
});

import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';
import { postWorkflowV109 } from './post.workflow.v1.0.9';
import { postWorkflowV110 } from './post.workflow.v1.0.10';

const OLD = 'old-access-token-value';
const NEW = 'new-access-token-value';
const REFRESH = 'refresh-token-value';
const APP_SECRET = 'comment-access-value';

const provider = {
  editor: 'normal',
  comment: jest.fn(),
  post: jest.fn(),
};

beforeEach(() => {
  recorded.length = 0;
  delete process.env.STRIPE_SECRET_KEY;
  jest
    .spyOn(AuthService, 'decryptIntegrationToken')
    .mockImplementation((v: any) => (typeof v === 'string' ? v.replace('enc2::', '') : v));

  const channel = {
    id: 'i1',
    name: 'Shop',
    customName: null as string | null,
    organizationId: 'org-1',
    providerIdentifier: 'threads',
    internalId: 'x1',
    rootInternalId: 'x1',
    disabled: false,
    refreshNeeded: false,
    token: `enc2::${OLD}`,
    refreshToken: `enc2::${REFRESH}`,
    customInstanceDetails: APP_SECRET,
  };
  const row = (id: string, parentPostId: string | null) => ({
    id,
    parentPostId,
    organizationId: 'org-1',
    state: 'QUEUE',
    publishDate: '2026-10-02T15:29:00.000Z',
    content: 'Hello',
    settings: '{"__type":"threads"}',
    image: '[]',
    delay: 0,
    releaseId: null as string | null,
    integration: { ...channel },
  });

  provider.post.mockReset().mockImplementation(async (_id: string, token: string, [item]: any[]) => {
    if (token === OLD) {
      // A platform that takes the token in the request, as Threads does.
      throw new RefreshToken(
        'threads',
        JSON.stringify({ error: { message: 'expired' }, access_token: token }),
        `text=Hello&access_token=${token}`,
        'expired'
      );
    }
    return [{ id: item.id, postId: 'r1', releaseURL: 'https://x.test/r1', status: 'completed' }];
  });
  provider.comment
    .mockReset()
    .mockImplementation(async (_id: string, _post: string, _last: string, _token: string, [item]: any[]) => [
      { id: item.id, postId: 'r2', releaseURL: 'https://x.test/r2', status: 'completed' },
    ]);

  activity = Object.create(PostActivity.prototype);
  Object.assign(activity, {
    _logger: { error: jest.fn(), log: jest.fn(), warn: jest.fn() },
    _integrationManager: { getSocialIntegration: () => provider },
    _integrationService: {
      needsPageSelection: () => false,
      getIntegrationById: jest.fn(async () => ({
        ...channel,
        token: channel.token.replace('enc2::', ''),
        refreshToken: REFRESH,
      })),
    },
    _refreshIntegrationService: {
      refresh: jest.fn(async () => {
        channel.token = `enc2::${NEW}`;
        return { accessToken: NEW, refreshToken: REFRESH, expiresIn: 3600 };
      }),
    },
    _postService: {
      getPostById: jest.fn(async (id: string) => row(id, id === 'p1' ? null : 'p1')),
      getPostsRecursively: jest.fn(async () => [row('p1', null), row('c1', 'p1')]),
      updateTags: jest.fn(async (_org: string, posts: unknown) => posts),
      updateMedia: jest.fn(async (): Promise<unknown[]> => []),
      updatePost: jest.fn(),
      updateResolvedRelease: jest.fn(),
      changeState: jest.fn(),
      checkPlugs: jest.fn(async (): Promise<unknown[]> => []),
      checkInternalPlug: jest.fn(async (): Promise<unknown[]> => []),
      getPostByForWebhookId: jest.fn(async () => ({})),
    },
    _notificationService: { inAppNotification: jest.fn() },
    _webhookService: { getWebhooksForDelivery: jest.fn(async (): Promise<unknown[]> => []) },
    _temporalService: { client: { getRawClient: () => ({ workflow: { start: jest.fn() } }) } },
  });
});
afterEach(() => jest.restoreAllMocks());

const args = { taskQueue: 'threads', postId: 'p1', organizationId: 'org-1' };
const secrets = [OLD, NEW, REFRESH, APP_SECRET, 'enc2::'];
const leaks = () =>
  recorded
    .filter(({ value }) => secrets.some((secret) => value.includes(secret)))
    .map((r) => `${r.activity} ${r.way}`);

// Proof that the run below would notice a token, and why v1.0.10 exists.
it('v1.0.9 wrote tokens to the history', async () => {
  await postWorkflowV109(args);
  expect(leaks()).toEqual(
    expect.arrayContaining(['getPost out', 'postSocial in', 'refreshTokenWithCause out'])
  );
});

it('v1.0.10 publishes a post and its comment through a token refresh, and no token is written', async () => {
  await postWorkflowV110(args);

  // It did all of it: refused with the old token, sent with the new one.
  expect(provider.post.mock.calls.map(([, token]) => token)).toEqual([OLD, NEW]);
  expect(provider.comment).toHaveBeenCalledTimes(1);
  expect(provider.comment.mock.calls[0][3]).toBe(NEW);
  expect(activity._postService.changeState).not.toHaveBeenCalled();

  expect(leaks()).toEqual([]);
  expect(recorded.length).toBeGreaterThan(8);
});

it('a failed post keeps no token either, in the history or on the post', async () => {
  provider.post.mockImplementation(async (_id: string, token: string) => {
    throw new RefreshToken('threads', JSON.stringify({ request: JSON.stringify({ access_token: token }) }), `access_token=${token}`);
  });
  activity._refreshIntegrationService.refresh.mockResolvedValue(false);

  await postWorkflowV110(args);

  expect(activity._postService.changeState).toHaveBeenCalledWith('p1', 'ERROR', expect.anything(), expect.anything());
  expect(leaks()).toEqual([]);
});

it('a channel removed while the post waited is reported, not published', async () => {
  activity._integrationService.getIntegrationById.mockResolvedValue(null);

  await postWorkflowV110(args);

  expect(provider.post).not.toHaveBeenCalled();
  const [, , body] = activity._notificationService.inAppNotification.mock.calls.at(-1);
  expect(body).toContain('This channel is no longer connected to Postra.');
});
