/**
 * A post with 21 photos on Instagram was refused with "At most 20 media files
 * in one post" before the channel's own check ran, so the composer never said
 * how many to remove and the feature report got no code.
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

import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';

function service(provider: any, identifier: string) {
  const s = Object.create(PostsService.prototype) as PostsService;
  Object.assign(s, {
    _integrationService: {
      getIntegrationsByIds: jest.fn().mockResolvedValue([
        { id: 'i1', providerIdentifier: identifier, name: 'I', additionalSettings: '[]' },
      ]),
    },
    _integrationManager: { getSocialIntegration: () => provider },
  });
  return s;
}

const images = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i}`, path: `https://cdn.example.com/${i}.jpg` }));

const check = (s: PostsService, n: number) =>
  s.validatePosts('org', [
    { integration: { id: 'i1' }, settings: { post_type: 'post' }, value: [{ content: 'x', image: images(n) }] },
  ] as any);

describe('PostsService.validatePosts - more media than a post takes', () => {
  it('lets Instagram say how many photos to remove, with a code for the report', async () => {
    const [result] = await check(service(new InstagramStandaloneProvider(), 'instagram-standalone'), 21);
    expect(result.errors).toBe(
      'Instagram allows up to 20 photos or videos in one post. You have 21, so remove 1.'
    );
    expect(result.code).toBe(
      'instagram-standalone.media.instagram_allows_up_to_n_photos_or_videos_in_one_p'
    );
    expect(result.tooManyMedia).toBe(true);
  });

  it('does not run any channel check on the files of an over-limit post', async () => {
    const checkValidity = jest.fn().mockResolvedValue(true);
    const provider = { checkValidity, maxLength: () => 5000 };
    const [result] = await check(service(provider, 'facebook'), 25);
    expect(checkValidity).not.toHaveBeenCalled();
    expect(result.errors).toBe('At most 20 media files in one post');
    expect(result.code).toBe('facebook.media.at_most_n_media_files_in_one_post');
  });

  it('runs the channel check as before up to 20', async () => {
    const checkValidity = jest.fn().mockResolvedValue(true);
    const provider = { checkValidity, maxLength: () => 5000 };
    const [result] = await check(service(provider, 'facebook'), 20);
    expect(checkValidity).toHaveBeenCalledTimes(1);
    expect(result.errors).toBe(true);
    expect(result.tooManyMedia).toBe(false);
  });
});
