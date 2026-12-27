// Importing the real services drags integration.manager → nostr-tools (ESM).
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({ SubscriptionService: class {} })
);

import { IntegrationSchedulePostTool } from './integration.schedule.post';
import { postAllowance } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

// The dashboard enforces posts_per_month through CheckPolicies; the agent
// tool created posts without asking, so a Starter org could pass 400. The
// counting itself (per billing month) is PostsService.postCapReached,
// tested on the stack (post-cap-window.spec.ts); here: the tool asks it with
// the plan's limit and every post of the batch.
const build = (tier: string | null, used: number, trialing = false) => {
  const postsService = {
    postCapReached: jest.fn(
      async (_org: string, _anchor: unknown, limit: number, posts: unknown[]) =>
        used + posts.length > limit
    ),
  };
  const subscriptionService = {
    getSubscription: jest
      .fn()
      .mockResolvedValue(
        tier ? { subscriptionTier: tier, createdAt: new Date() } : null
      ),
    isTrailing: jest.fn().mockResolvedValue(trialing),
    // SubscriptionService.postCap, over the mocks above.
    postCap: async (orgId: string, orgCreatedAt: string) =>
      process.env.STRIPE_PUBLISHABLE_KEY
        ? postAllowance(
            await subscriptionService.getSubscription(orgId),
            orgCreatedAt,
            await subscriptionService.isTrailing(orgId)
          )
        : undefined,
  };
  const tool = new IntegrationSchedulePostTool(
    postsService as any,
    {} as any,
    subscriptionService as any
  ) as any;
  return { tool, postsService, subscriptionService };
};
const posts = (n: number) => Array.from({ length: n }, () => ({}));

describe('agent post cap', () => {
  const key = process.env.STRIPE_PUBLISHABLE_KEY;
  beforeEach(() => (process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test'));
  afterAll(() => (process.env.STRIPE_PUBLISHABLE_KEY = key));

  it('stops a Starter trial at 15 posts, and a paid Starter never', async () => {
    const { tool, postsService } = build('STANDARD', 15, true);
    await expect(tool.postLimitReached('org-1', new Date().toISOString(), posts(1))).resolves.toBe(true);
    expect(postsService.postCapReached.mock.calls[0][2]).toBe(15);
    const paid = build('STANDARD', 400);
    await expect(paid.tool.postLimitReached('org-1', new Date().toISOString(), posts(1))).resolves.toBe(false);
  });

  // A trial posts at most 15, whatever the plan.
  it('stops a Business trial at 15 posts, like the app', async () => {
    const { tool, postsService } = build('ULTIMATE', 15, true);
    await expect(tool.postLimitReached('org-1', new Date().toISOString(), posts(1))).resolves.toBe(true);
    expect(postsService.postCapReached.mock.calls[0][2]).toBe(15);
  });

  // One batch of ten at 14 of 15 went through in full.
  it('counts the whole batch, not just whether one more fits', async () => {
    const { tool } = build('STANDARD', 14, true);
    await expect(tool.postLimitReached('org-1', new Date().toISOString(), posts(10))).resolves.toBe(true);
    await expect(tool.postLimitReached('org-1', new Date().toISOString(), posts(1))).resolves.toBe(false);
  });

  it('lets a trial below the cap through', async () => {
    const { tool } = build('STANDARD', 14, true);
    await expect(tool.postLimitReached('org-1', new Date().toISOString(), posts(1))).resolves.toBe(false);
  });

  it('treats an org without a plan as FREE', async () => {
    const { tool } = build(null, 0);
    await expect(tool.postLimitReached('org-1', new Date().toISOString(), posts(1))).resolves.toBe(true);
  });

  it('does not count when billing is off', async () => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
    const { tool, postsService } = build('STANDARD', 10_000);
    await expect(tool.postLimitReached('org-1', new Date().toISOString(), posts(1))).resolves.toBe(false);
    expect(postsService.postCapReached).not.toHaveBeenCalled();
  });
});

// The check above runs before any post is written, so saves at once
// could all pass it. createPost counts again behind a lock with this cap.
describe('agent post cap passed to createPost', () => {
  const key = process.env.STRIPE_PUBLISHABLE_KEY;
  afterAll(() => (process.env.STRIPE_PUBLISHABLE_KEY = key));

  it("is the plan's monthly posts from the subscription's start", async () => {
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test';
    const { tool } = build('STANDARD', 0);
    const cap = await tool.postCap('org-1', new Date(0).toISOString());
    expect(cap.limit).toBe(1_000_000);
    expect(cap.anchor).toBeInstanceOf(Date);
  });

  it('is none when billing is off', async () => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
    const { tool } = build('STANDARD', 0);
    await expect(tool.postCap('org-1', new Date().toISOString())).resolves.toBeUndefined();
  });

  // The dashboard and the public API count the
  // month from Stripe's billing anchor; the agent still counted
  // from the subscription's creation, a week off after a trial.
  it("counts the month from Stripe's billing anchor, like the dashboard", async () => {
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test';
    const { tool, subscriptionService } = build('STANDARD', 0);
    const createdAt = new Date('2026-10-03T14:08:54Z');
    const periodAnchor = new Date('2026-10-09T09:35:51Z');
    subscriptionService.getSubscription.mockResolvedValue({ subscriptionTier: 'STANDARD', createdAt, periodAnchor });
    expect((await tool.postCap('org-1', new Date(0).toISOString())).anchor).toEqual(periodAnchor);
    subscriptionService.getSubscription.mockResolvedValue({ subscriptionTier: 'STANDARD', createdAt, periodAnchor: null });
    expect((await tool.postCap('org-1', new Date(0).toISOString())).anchor).toEqual(createdAt);
  });
});

// A Facebook post scheduled through the MCP had no `post_type` in
// its settings (optional in FacebookDto, so the tool saved it as given). When
// it failed and was retried in the web editor, the editor's empty select sent
// '' and validation refused it ("post_type must be one of the following
// values: post, story") until "Post" was picked by hand.
import { settingsFromAgent, withDefaultSettings } from './integration.schedule.post';

describe('settings the agent leaves out', () => {
  it.each(['facebook', 'instagram', 'instagram-standalone'])(
    '%s gets post_type "post"',
    (provider) => {
      expect(withDefaultSettings(provider, {})).toEqual({ post_type: 'post' });
    }
  );

  it('keeps a post_type the agent chose', () => {
    expect(withDefaultSettings('facebook', { post_type: 'story' })).toEqual({ post_type: 'story' });
    expect(withDefaultSettings('instagram', { post_type: 'story', is_trial_reel: false })).toEqual({
      post_type: 'story',
      is_trial_reel: false,
    });
  });

  it('adds nothing for other platforms', () => {
    expect(withDefaultSettings('x', { who_can_reply_post: 'everyone' })).toEqual({ who_can_reply_post: 'everyone' });
  });
});

// An assistant sent `__type: "post"` among the settings. That key names the
// platform; replaced, the post went to a publish queue called "post", which
// no worker reads, and stayed "scheduled" past its time.
describe('the platform of a post the agent schedules', () => {
  it('is not a setting the agent can pass', () => {
    expect(
      settingsFromAgent([
        { key: 'post_type', value: 'story' },
        { key: '__type', value: 'post' },
      ])
    ).toEqual({ post_type: 'story' });
  });

  it("is the channel's in the post that is saved", async () => {
    const createPost = jest.fn().mockResolvedValue([{ postId: 'p1', integration: 'c1' }]);
    const tool = new IntegrationSchedulePostTool(
      {
        createPost,
        validatePosts: jest.fn().mockResolvedValue([{ valid: true, errors: true, name: 'Channel' }]),
      } as any,
      { getIntegrationById: jest.fn().mockResolvedValue({ id: 'c1', providerIdentifier: 'instagram' }) } as any,
      { postCap: jest.fn().mockResolvedValue(undefined) } as any
    ) as any;
    const organization = JSON.stringify({ id: 'o1', createdAt: new Date().toISOString() });
    const result = await tool.run().execute(
      {
        socialPost: [
          {
            integrationId: 'c1',
            isPremium: false,
            date: new Date(Date.now() + 3_600_000).toISOString(),
            shortLink: false,
            type: 'schedule',
            settings: [
              { key: 'post_type', value: 'story' },
              { key: '__type', value: 'post' },
            ],
            postsAndComments: [{ content: '<p>Hello</p>', attachments: [] }],
          },
        ],
      },
      { requestContext: { get: () => organization, set: () => undefined } }
    );
    expect(result.errors).toBeUndefined();
    expect(createPost.mock.calls[0][1].posts[0].settings).toEqual({ post_type: 'story', __type: 'instagram' });
  });
});

// A draft skips the channel's checks until it is scheduled, but no post can
// hold more files than any platform takes.
describe('a draft from the agent with more files than a post takes', () => {
  it('is refused and nothing is saved', async () => {
    const createPost = jest.fn().mockResolvedValue([{ postId: 'p1', integration: 'c1' }]);
    const tool = new IntegrationSchedulePostTool(
      {
        createPost,
        validatePosts: jest.fn().mockResolvedValue([
          {
            valid: true,
            errors: 'Instagram allows up to 20 photos or videos in one post. You have 21, so remove 1.',
            tooManyMedia: true,
            name: 'Channel',
          },
        ]),
      } as any,
      { getIntegrationById: jest.fn().mockResolvedValue({ id: 'c1', providerIdentifier: 'instagram' }) } as any,
      { postCap: jest.fn().mockResolvedValue(undefined) } as any
    ) as any;
    const organization = JSON.stringify({ id: 'o1', createdAt: new Date().toISOString() });
    const result = await tool.run().execute(
      {
        socialPost: [
          {
            integrationId: 'c1',
            isPremium: false,
            date: new Date(Date.now() + 3_600_000).toISOString(),
            shortLink: false,
            type: 'draft',
            settings: [],
            postsAndComments: [{ content: '<p>Hello</p>', attachments: [] }],
          },
        ],
      },
      { requestContext: { get: () => organization, set: () => undefined } }
    );
    expect(result.errors).toContain('You have 21, so remove 1.');
    expect(JSON.stringify(result)).not.toContain('validation failed');
    expect(createPost).not.toHaveBeenCalled();
  });
});

// Every refusal of this tool returns { errors } beside or instead of
// { output }. The output schema took only { output }, so Mastra turned each
// refusal into "Tool output validation failed ... Invalid input", with the
// refusal buried inside.
describe('a refusal from the schedule tool', () => {
  it('reaches the agent as the refusal, not as an output validation error', async () => {
    const createPost = jest.fn();
    const tool = new IntegrationSchedulePostTool(
      {
        createPost,
        validatePosts: jest.fn().mockResolvedValue([{ valid: false, emptyContent: true, errors: true, name: 'Channel' }]),
      } as any,
      { getIntegrationById: jest.fn().mockResolvedValue({ id: 'c1', providerIdentifier: 'x' }) } as any,
      { postCap: jest.fn().mockResolvedValue(undefined) } as any
    ) as any;
    const organization = JSON.stringify({ id: 'o1', createdAt: new Date().toISOString() });
    const result = await tool.run().execute(
      {
        socialPost: [
          {
            integrationId: 'c1',
            isPremium: false,
            date: new Date(Date.now() + 3_600_000).toISOString(),
            shortLink: false,
            type: 'schedule',
            settings: [],
            postsAndComments: [{ content: '', attachments: [] }],
          },
        ],
      },
      { requestContext: { get: () => organization, set: () => undefined } }
    );
    expect(result).toEqual({
      errors: 'Channel: Your post should have at least one character or one image.',
    });
    expect(createPost).not.toHaveBeenCalled();
  });
});
