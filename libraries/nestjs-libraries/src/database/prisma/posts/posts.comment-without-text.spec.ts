/**
 * A comment made of a photo alone passed every check and failed on the
 * platform after the post was already out. The check now says so on
 * scheduling, for the web app, the phone app and the assistants alike.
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
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';
import { LinkedinPageProvider } from '@gitroom/nestjs-libraries/integrations/social/linkedin.page.provider';
import { LinkedinProvider } from '@gitroom/nestjs-libraries/integrations/social/linkedin.provider';
import { TiktokProvider } from '@gitroom/nestjs-libraries/integrations/social/tiktok.provider';
import { ThreadsProvider } from '@gitroom/nestjs-libraries/integrations/social/threads.provider';

const errorsFor = async (provider: any, comment: string, file: string) => {
  jest.spyOn(provider, 'checkValidity').mockResolvedValue(true);
  const s = Object.create(PostsService.prototype) as PostsService;
  Object.assign(s, {
    _integrationService: {
      getIntegrationsByIds: async () => [
        { id: 'i1', providerIdentifier: provider.identifier, name: 'I', additionalSettings: '[]' },
      ],
    },
    _integrationManager: { getSocialIntegration: () => provider },
  });
  const [result] = await s.validatePosts('org', [
    {
      integration: { id: 'i1' },
      settings: {},
      value: [
        { content: '<p>Post</p>', image: [] },
        { content: comment, image: [{ path: `https://cdn.test/${file}` }] },
      ],
    },
  ] as any);
  return result.errors;
};

it.each([
  [new InstagramProvider(), 'An Instagram comment needs text.'],
  [new InstagramStandaloneProvider(), 'An Instagram comment needs text.'],
  [new LinkedinProvider(), 'A LinkedIn comment needs text.'],
  [new LinkedinPageProvider(), 'A LinkedIn comment needs text.'],
  [new TiktokProvider(), 'A TikTok comment needs text.'],
])('a photo alone is refused with the reason (%#)', async (provider, message) => {
  expect(await errorsFor(provider, '<p></p>', 'a.jpg')).toBe(message);
  expect(await errorsFor(provider, '<p>Hello</p>', 'a.jpg')).toBe(true);
});

it('Facebook takes a photo alone, but not a video alone', async () => {
  expect(await errorsFor(new FacebookProvider(), '', 'a.jpg')).toBe(true);
  expect(await errorsFor(new FacebookProvider(), '', 'clip.mp4')).toBe(
    'Facebook comments can have a photo, but not a video'
  );
  expect(await errorsFor(new FacebookProvider(), '<p>Hello</p>', 'clip.mp4')).toBe(true);
});

it('a platform whose replies can be a photo alone is left as it was', async () => {
  expect(await errorsFor(new ThreadsProvider(), '', 'a.jpg')).toBe(true);
});
