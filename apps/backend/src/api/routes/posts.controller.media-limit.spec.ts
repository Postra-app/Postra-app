/**
 * A draft is saved without the channel's own checks, but /posts used to stop
 * a post with more than 20 files before it was read. Now that the composer
 * is told per channel how many to remove, the save must still refuse it.
 */
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (v: string) => v },
}));

jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));

import { PostsController } from '@gitroom/backend/api/routes/posts.controller';
import { PublicIntegrationsController } from '@gitroom/backend/public-api/routes/v1/public.integrations.controller';

const over = {
  id: 'i1',
  identifier: 'instagram-standalone',
  name: 'I',
  valid: true,
  errors: 'Instagram allows up to 20 photos or videos in one post. You have 21, so remove 1.',
  emptyContent: false,
  tooLong: false,
  tooManyMedia: true,
};

const draft = {
  type: 'draft',
  posts: [{ integration: { id: 'i1' }, settings: {}, value: [{ content: 'x', image: [] as unknown[] }] }],
};

function postsService() {
  return {
    validatePosts: jest.fn().mockResolvedValue([over]),
    mapTypeToPost: jest.fn(async (b: any) => b),
    createPost: jest.fn(),
  };
}

describe('saving a draft with more files than a post takes', () => {
  it('is refused on /posts and nothing is saved', async () => {
    const service = postsService();
    const c = Object.create(PostsController.prototype) as any;
    Object.assign(c, { _postsService: service, _permissionsService: { postCap: jest.fn() } });
    const refused = await c.createPostOnce({ id: 'o1' }, draft).catch((e: any) => e);
    expect(JSON.stringify(refused.getResponse?.() ?? refused.message)).toContain('so remove 1');
    expect(service.createPost).not.toHaveBeenCalled();
  });

  it('is refused on the public API and nothing is saved', async () => {
    const service = postsService();
    const c = Object.create(PublicIntegrationsController.prototype) as any;
    Object.assign(c, { _postsService: service });
    const refused = await c.createPostOnce({ id: 'o1' }, draft).catch((e: any) => e);
    expect(JSON.stringify(refused.getResponse?.() ?? refused.message)).toContain('so remove 1');
    expect(service.createPost).not.toHaveBeenCalled();
  });
});
