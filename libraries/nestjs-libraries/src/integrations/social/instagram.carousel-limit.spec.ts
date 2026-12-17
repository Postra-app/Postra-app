/**
 * Meta takes up to 20 pictures and videos in one carousel. We refused the
 * eleventh, so a customer had to split a post Instagram would have taken.
 */
jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));

import { validateSync } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';
import { PostContent } from '@gitroom/nestjs-libraries/dtos/posts/create.post.dto';

const media = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    path: `https://cdn.postra.co.uk/x${i}.${i % 5 ? 'jpg' : 'mp4'}`,
  }));

describe.each([
  ['Facebook Login', new InstagramProvider()],
  ['Instagram Login', new InstagramStandaloneProvider()],
])('Instagram carousel, %s', (_, provider) => {
  it('takes 20 pictures and videos', async () => {
    for (const n of [1, 10, 11, 20]) {
      await expect(provider.checkValidity([media(n)], {}, [])).resolves.toBe(true);
    }
  });

  it('says the limit and how many to remove', async () => {
    await expect(provider.checkValidity([media(21)], {}, [])).resolves.toBe(
      'Instagram allows up to 20 photos or videos in one post. You have 21, so remove 1.'
    );
    await expect(provider.checkValidity([media(25)], {}, [])).resolves.toBe(
      'Instagram allows up to 20 photos or videos in one post. You have 25, so remove 5.'
    );
  });
});

it('the API lets through as many files as the carousel takes', () => {
  const errors = (n: number) =>
    validateSync(
      plainToInstance(PostContent, { content: 'x', image: media(n) })
    ).filter((e) => e.property === 'image' && e.constraints?.arrayMaxSize);
  expect(errors(20)).toHaveLength(0);
  expect(errors(21)).toHaveLength(1);
});
