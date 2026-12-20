jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

import { PostActivity } from './post.activity';

// A provider without refreshCron (TikTok: the token is stored for 23 hours)
// was refreshed only after the platform refused the token. A channel that
// posts every morning got a 401 `access_token_invalid` every morning, then a
// refresh and a second pass. When the stored expiry has passed, the token is
// refreshed before the post goes out.
describe('publishing on a channel whose stored token has expired', () => {
  const HOUR = 60 * 60 * 1000;

  const setup = (opts: {
    expiresInMs: number;
    provider?: Record<string, unknown>;
    channel?: Record<string, unknown>;
    refresh?: jest.Mock;
  }) => {
    const stale = {
      id: 'i1',
      organizationId: 'o1',
      providerIdentifier: 'tiktok',
      token: 'old',
      refreshToken: 'r-old',
      tokenExpiration: new Date(Date.now() + opts.expiresInMs),
      refreshNeeded: false,
      inBetweenSteps: false,
      ...(opts.channel || {}),
    };
    const fresh = { ...stale, token: 'new', refreshToken: 'r-new', tokenExpiration: new Date(Date.now() + 23 * HOUR) };
    const reads = [stale, fresh];
    const refresh = opts.refresh ?? jest.fn().mockResolvedValue({ accessToken: 'new' });
    const setBetweenSteps = jest.fn();
    const postSocialBody = jest.fn().mockResolvedValue([{ id: 'p1', status: 'posted' }]);
    const postCommentBody = jest.fn().mockResolvedValue([{ id: 'c1', status: 'posted' }]);
    const activity = Object.create(PostActivity.prototype) as any;
    Object.assign(activity, {
      _integrationManager: { getSocialIntegration: () => opts.provider ?? { refreshBeforePublish: true } },
      _integrationService: { getIntegrationById: jest.fn(async () => reads.shift() ?? fresh) },
      _refreshIntegrationService: { refresh, setBetweenSteps },
      _logger: { warn: jest.fn() },
      postSocialBody,
      postCommentBody,
    });
    return { activity, refresh, setBetweenSteps, postSocialBody, postCommentBody };
  };

  it('refreshes first and publishes with the new token', async () => {
    const t = setup({ expiresInMs: -5 * 60 * 1000 });
    await t.activity.postSocialById('o1', 'i1', [{ id: 'p1' }]);
    expect(t.refresh).toHaveBeenCalledTimes(1);
    expect(t.postSocialBody.mock.calls[0][0].token).toBe('new');
  });

  it('does the same before a comment', async () => {
    const t = setup({ expiresInMs: -5 * 60 * 1000 });
    await t.activity.postCommentById('o1', 'i1', 'p1', undefined, [{ id: 'c1' }]);
    expect(t.refresh).toHaveBeenCalledTimes(1);
    expect(t.postCommentBody.mock.calls[0][2].token).toBe('new');
  });

  it('leaves a token that is still valid alone', async () => {
    const t = setup({ expiresInMs: 2 * HOUR });
    await t.activity.postSocialById('o1', 'i1', [{ id: 'p1' }]);
    expect(t.refresh).not.toHaveBeenCalled();
    expect(t.postSocialBody.mock.calls[0][0].token).toBe('old');
  });

  it('only refreshes early where publishing uses the stored token', async () => {
    // Discord posts with the bot's token: a failed early refresh of the
    // user's token would have flagged a channel that publishes fine.
    for (const provider of [{}, { noRefreshBeforeCall: true }, { refreshCron: true }]) {
      const t = setup({ expiresInMs: -HOUR, provider });
      await t.activity.postSocialById('o1', 'i1', [{ id: 'p1' }]);
      expect(t.refresh).not.toHaveBeenCalled();
    }
  });

  it('leaves a channel waiting for a reconnect or without a refresh token to the usual path', async () => {
    const channels: Array<Record<string, unknown>> = [{ refreshNeeded: true }, { inBetweenSteps: true }, { refreshToken: null }];
    for (const channel of channels) {
      const t = setup({ expiresInMs: -HOUR, channel });
      await t.activity.postSocialById('o1', 'i1', [{ id: 'p1' }]);
      expect(t.refresh).not.toHaveBeenCalled();
      expect(t.postSocialBody).toHaveBeenCalledTimes(1);
    }
  });

  it('still publishes when the early refresh fails, and tells nobody', async () => {
    for (const refresh of [jest.fn().mockResolvedValue(false), jest.fn().mockRejectedValue(new Error('reconnect failed'))]) {
      const t = setup({ expiresInMs: -HOUR, refresh });
      await t.activity.postSocialById('o1', 'i1', [{ id: 'p1' }]);
      expect(t.postSocialBody).toHaveBeenCalledTimes(1);
      expect(t.postSocialBody.mock.calls[0][0].token).toBe('old');
      expect(t.setBetweenSteps).not.toHaveBeenCalled();
    }
  });
});

describe('providers that refresh before publishing', () => {
  it('are TikTok, YouTube and Google Business, and not Discord', () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { TiktokProvider } = require('@gitroom/nestjs-libraries/integrations/social/tiktok.provider');
    const { YoutubeProvider } = require('@gitroom/nestjs-libraries/integrations/social/youtube.provider');
    const { GmbProvider } = require('@gitroom/nestjs-libraries/integrations/social/gmb.provider');
    const { DiscordProvider } = require('@gitroom/nestjs-libraries/integrations/social/discord.provider');
    /* eslint-enable @typescript-eslint/no-require-imports */
    expect(new TiktokProvider().refreshBeforePublish).toBe(true);
    expect(new YoutubeProvider().refreshBeforePublish).toBe(true);
    expect(new GmbProvider().refreshBeforePublish).toBe(true);
    expect(new DiscordProvider().refreshBeforePublish).toBeUndefined();
  });
});
