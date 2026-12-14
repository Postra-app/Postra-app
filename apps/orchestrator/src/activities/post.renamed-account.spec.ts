jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

// The in-memory Redis, not whatever REDIS_URL the shell has.
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => {
  delete process.env.REDIS_URL;
  return jest.requireActual('@gitroom/nestjs-libraries/redis/redis.service');
});

import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { PostActivity } from './post.activity';

// The post preview sent to a client showed the handle the Bluesky account had
// on the day it was connected, long after it had been changed.
describe('publishing to an account that was renamed on its platform', () => {
  const run = async (id: string, username: string | undefined, updateUsername: jest.Mock) => {
    jest.spyOn(AuthService, 'decryptIntegrationToken').mockImplementation((v: any) => v);
    delete process.env.STRIPE_SECRET_KEY;
    const post = { id, content: 'Hello', settings: '{}', image: '[]' };
    const activity = Object.create(PostActivity.prototype) as any;
    Object.assign(activity, {
      _logger: { error: jest.fn(), log: jest.fn(), warn: jest.fn() },
      _integrationManager: {
        getSocialIntegration: () => ({
          editor: 'normal',
          post: async () => [{ id, postId: 'r1', releaseURL: 'https://x.test/r1', username }],
        }),
      },
      _integrationService: { needsPageSelection: () => false, updateUsername },
      _postService: {
        getPostById: jest.fn().mockResolvedValue({ id, releaseId: null }),
        updateTags: jest.fn().mockResolvedValue([post]),
        updateMedia: jest.fn().mockResolvedValue([]),
        updatePost: jest.fn(),
      },
      _temporalService: { client: { getRawClient: () => ({ workflow: { start: jest.fn() } }) } },
    });
    return activity.postSocialBody(
      { id: 'i1', organizationId: 'o1', providerIdentifier: 'bluesky', internalId: 'did:plc:a', token: 't', refreshToken: null, profile: 'old.bsky.social' },
      [post]
    );
  };

  it('saves the new name', async () => {
    const update = jest.fn().mockResolvedValue({ count: 1 });
    await run('p-new', 'example.com', update);
    expect(update).toHaveBeenCalledWith('i1', 'example.com');
  });

  it('writes nothing when the name is the same or not known', async () => {
    const update = jest.fn();
    await run('p-same', 'old.bsky.social', update);
    await run('p-none', undefined, update);
    expect(update).not.toHaveBeenCalled();
  });

  it('does not fail a published post when the name cannot be saved', async () => {
    const update = jest.fn().mockRejectedValue(new Error('database'));
    expect((await run('p-fail', 'example.com', update))[0].postId).toBe('r1');
  });
});
