// See get-post-missing.spec.ts: jsdom does not start here and is not needed.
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
jest.mock('@gitroom/nestjs-libraries/media/fetch.media.buffer', () => ({
  ...jest.requireActual('@gitroom/nestjs-libraries/media/fetch.media.buffer'),
  fetchMediaBuffer: jest.fn(),
}));

import sharp from 'sharp';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { fetchMediaBuffer } from '@gitroom/nestjs-libraries/media/fetch.media.buffer';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { GmbProvider } from '@gitroom/nestjs-libraries/integrations/social/gmb.provider';
import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';
import { ThreadsProvider } from '@gitroom/nestjs-libraries/integrations/social/threads.provider';
import { TiktokProvider } from '@gitroom/nestjs-libraries/integrations/social/tiktok.provider';
import { XProvider } from '@gitroom/nestjs-libraries/integrations/social/x.provider';

/**
 * Instagram takes only JPEG, and a post's image went to it as it was uploaded,
 * so a post with a WebP image was refused. Only TikTok had a conversion, and
 * only for PNG.
 */
const CDN = 'https://cdn.example.com/2026/12/13/';

const picture = (alpha: boolean) =>
  sharp({
    create: {
      width: 40,
      height: 30,
      channels: alpha ? 4 : 3,
      background: alpha ? { r: 0, g: 0, b: 0, alpha: 0 } : '#336699',
    },
  });

const publish = async (provider: object, name: string, file: Buffer) => {
  (fetchMediaBuffer as jest.Mock).mockResolvedValue(file);
  const repository = { updateImages: jest.fn() };
  const service = new PostsService(
    repository as any,
    ...(Array(11).fill({}) as [any, any, any, any, any, any, any, any, any, any, any])
  );
  const uploadFile = jest.fn(async (f: { buffer: Buffer; mimetype: string }) => {
    const ext = (await sharp(f.buffer).metadata()).format === 'png' ? 'png' : 'jpg';
    return { path: `${CDN}converted.${ext}`, originalname: `converted.${ext}` };
  });
  (service as any).storage = { uploadFile };
  const [media] = await service.updateMedia(
    'org-1',
    'post-1',
    [{ id: 'm1', path: CDN + name, aiGenerated: false }],
    (provider as { acceptedImages?: any }).acceptedImages
  );
  return { media, sent: uploadFile.mock.calls[0]?.[0], repository };
};

const of = <T extends object>(provider: new (...args: any[]) => T) =>
  Object.create(provider.prototype, Object.getOwnPropertyDescriptors(new (provider as any)()));

describe('an image in a format the platform does not take', () => {
  const instagrams = [InstagramProvider, InstagramStandaloneProvider];

  it.each(instagrams)('%p gets a WebP, a PNG and a GIF as JPEG', async (Provider) => {
    const files: [string, Buffer][] = [
      ['a.webp', await picture(false).webp().toBuffer()],
      ['a.png', await picture(false).png().toBuffer()],
      ['a.gif', await picture(false).gif().toBuffer()],
    ];
    for (const [name, file] of files) {
      const { media, sent, repository } = await publish(of(Provider), name, file);
      expect(media.path).toBe(`${CDN}converted.jpg`);
      expect(sent?.mimetype).toBe('image/jpeg');
      expect(await sharp(sent!.buffer).metadata()).toMatchObject({ format: 'jpeg', width: 40, height: 30 });
      // A retry reads the converted picture instead of converting again.
      expect(repository.updateImages).toHaveBeenCalledTimes(1);
    }
  });

  it('what was transparent is white on Instagram, not black', async () => {
    const { sent } = await publish(of(InstagramProvider), 'logo.png', await picture(true).png().toBuffer());
    const { data } = await sharp(sent!.buffer).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)].every((v) => v > 250)).toBe(true);
  });

  it.each([ThreadsProvider, GmbProvider, FacebookProvider])(
    '%p gets a transparent WebP as PNG, an opaque one as JPEG',
    async (Provider) => {
      const clear = await publish(of(Provider), 'a.webp', await picture(true).webp().toBuffer());
      expect(clear.media.path).toBe(`${CDN}converted.png`);
      const opaque = await publish(of(Provider), 'a.webp', await picture(false).webp().toBuffer());
      expect(opaque.media.path).toBe(`${CDN}converted.jpg`);
    }
  );

  it('a photo keeps the way up its EXIF gives it', async () => {
    const turned = await picture(false).withMetadata({ orientation: 6 }).webp().toBuffer();
    const { sent } = await publish(of(InstagramProvider), 'a.webp', turned);
    expect(await sharp(sent!.buffer).metadata()).toMatchObject({ width: 30, height: 40 });
  });
});

describe('an image the platform takes goes out as it was uploaded', () => {
  it.each([
    [InstagramProvider, 'a.jpg'],
    [InstagramProvider, 'a.jpeg'],
    [InstagramProvider, 'reel.mp4'],
    [ThreadsProvider, 'a.png'],
    [FacebookProvider, 'a.gif'],
    [TiktokProvider, 'a.webp'],
    [XProvider, 'a.webp'],
  ])('%p %s', async (Provider, name) => {
    const { media, sent, repository } = await publish(of(Provider as any), name, Buffer.alloc(0));
    expect(media.path).toBe(CDN + name);
    expect(sent).toBeUndefined();
    expect(repository.updateImages).not.toHaveBeenCalled();
  });
});
