jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));
const claims = new Set<string>();
const kept: number[] = [];
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    set: async (key: string, _v: string, _ex: string, seconds: number, nx?: string) => {
      if (nx && claims.has(key)) return null;
      claims.add(key);
      kept.push(seconds);
      return 'OK';
    },
    del: async (key: string) => (claims.delete(key) ? 1 : 0),
    get: async (): Promise<string | null> => null,
  },
}));

import 'reflect-metadata';
import { TemporalMetadataAccessor } from 'nestjs-temporal-core';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { PostActivity } from './post.activity';

// Two posts of one customer failed when they were due, for reasons that could
// be read from the posts themselves days before.
const HOUR = 3600_000;
const row = (over: object = {}) => ({
  id: 'p1',
  state: 'QUEUE',
  integrationId: 'i1',
  content: '<p>Hello</p>',
  image: '[]',
  settings: '{"post_type":"post"}',
  ...over,
});
const badComment = row({ id: 'c1', content: '', image: '[{"path":"https://cdn.test/a.mp4"}]' });

const build = (rows: object[], { plan = true, updatedAt = new Date(1) } = {}) => {
  const service = Object.create(PostsService.prototype) as any;
  const between = jest.fn(async (_from: Date, _to: Date) => [
    { id: 'p1', organizationId: 'o1', updatedAt },
  ]);
  Object.assign(service, {
    _integrationService: {
      getIntegrationsByIds: async () => [
        { id: 'i1', providerIdentifier: 'facebook', name: 'Bakery', additionalSettings: '[]' },
      ],
    },
    _integrationManager: { getSocialIntegration: () => new FacebookProvider() },
    getPostsRecursively: async () => rows,
    queuedPostsDueBetween: between,
  });
  const notify = jest.fn().mockResolvedValue(undefined);
  const activity = Object.create(PostActivity.prototype) as any;
  Object.assign(activity, {
    _postService: service,
    _notificationService: { inAppNotification: notify },
    _subscriptionService: { getSubscription: async () => (plan ? { id: 's' } : null) },
  });
  return { activity, notify, service, between };
};

beforeEach(() => {
  claims.clear();
  kept.length = 0;
});
afterEach(() => {
  delete process.env.STRIPE_SECRET_KEY;
  jest.restoreAllMocks();
});

it('tells the customer the day before, once, with the reason', async () => {
  const { activity, notify, between } = build([row(), badComment]);
  await activity.checkPostsBeforePosting();
  await activity.checkPostsBeforePosting();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0].slice(0, 6)).toEqual([
    'o1',
    'Your post for tomorrow needs a change',
    'Your post for tomorrow needs a change: Bakery: Facebook comments can have a photo, but not a video. Fix it now and it will go out on time.',
    true,
    true,
    'fail',
  ]);
  const [from, to] = between.mock.calls[0];
  expect(Math.round((from.getTime() - Date.now()) / HOUR)).toBe(20);
  expect(Math.round((to.getTime() - Date.now()) / HOUR)).toBe(24);
});

it('says nothing about a post that is fine', async () => {
  const { activity, notify } = build([row()]);
  expect(await activity.checkPostsBeforePosting()).toEqual({ posts: 1, told: 0 });
  expect(notify).not.toHaveBeenCalled();
});

it('checks an edited post again', async () => {
  await build([row(), badComment]).activity.checkPostsBeforePosting();
  const edited = build([row(), badComment], { updatedAt: new Date(2) });
  await edited.activity.checkPostsBeforePosting();
  expect(edited.notify).toHaveBeenCalledTimes(1);
});

it('stays quiet when the check itself failed, and tries again', async () => {
  const { activity, notify } = build([row()]);
  const check = jest
    .spyOn(FacebookProvider.prototype, 'checkValidity')
    .mockRejectedValue(new Error('timeout'));
  await activity.checkPostsBeforePosting();
  expect(notify).not.toHaveBeenCalled();
  expect(claims.size).toBe(0);
  await activity.checkPostsBeforePosting();
  expect(check).toHaveBeenCalledTimes(2);
});

it('leaves an account without a plan to its own notice', async () => {
  process.env.STRIPE_SECRET_KEY = 'x';
  const { activity, notify } = build([row(), badComment], { plan: false });
  await activity.checkPostsBeforePosting();
  expect(notify).not.toHaveBeenCalled();
});

it('claims a post for long only once it has an answer', async () => {
  const { activity } = build([row()]);
  await activity.checkPostsBeforePosting();
  expect(kept).toEqual([600, 2 * 86_400]);
});

it('names the limit of the part that is too long', async () => {
  const { service } = build([row(), row({ id: 'c1', content: 'x'.repeat(20) })]);
  jest.spyOn(FacebookProvider.prototype, 'maxLength').mockReturnValue(50);
  (FacebookProvider.prototype as any).commentMaxLength = () => 10;
  try {
    expect(await service.problemOfScheduledPost('o1', 'p1')).toEqual({
      channel: 'Bakery',
      reason: 'the comment is longer than 10 characters',
    });
  } finally {
    delete (FacebookProvider.prototype as any).commentMaxLength;
  }
});

it('reaches the worker as an activity', () => {
  const accessor = new (TemporalMetadataAccessor as any)();
  const { methods } = accessor.extractActivityMethods(Object.create(PostActivity.prototype));
  expect([...methods.keys()]).toContain('checkPostsBeforePosting');
});
