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

import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { fetchMediaBuffer } from '@gitroom/nestjs-libraries/media/fetch.media.buffer';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { GmbProvider } from '@gitroom/nestjs-libraries/integrations/social/gmb.provider';
import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';
import { MastodonProvider } from '@gitroom/nestjs-libraries/integrations/social/mastodon.provider';
import { PinterestProvider } from '@gitroom/nestjs-libraries/integrations/social/pinterest.provider';
import { SlackProvider } from '@gitroom/nestjs-libraries/integrations/social/slack.provider';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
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
    (provider as { acceptedImages?: any }).acceptedImages,
    (provider as { maxImageSize?: any }).maxImageSize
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

// TikTok refuses a 943x2048 phone screen (picture_size_check_failed): the
// longer side counts too, not only the shorter one.
describe('an image larger than the platform takes', () => {
  const sized = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#336699' } });

  it.each([
    ['a phone screen', 943, 2048, 884, 1920],
    ['a camera photo', 3024, 4032, 1080, 1440],
    ['a wide photo', 4032, 3024, 1440, 1080],
    ['a large square', 2048, 2048, 1080, 1080],
  ])('%s goes to TikTok smaller, in its own shape', async (_, w, h, width, height) => {
    for (const [name, file] of [
      ['a.jpg', await sized(w, h).jpeg().toBuffer()],
      ['a.png', await sized(w, h).png().toBuffer()],
    ] as [string, Buffer][]) {
      const { media, sent, repository } = await publish(of(TiktokProvider), name, file);
      expect(media.path).toBe(`${CDN}converted.jpg`);
      expect(await sharp(sent!.buffer).metadata()).toMatchObject({ format: 'jpeg', width, height });
      expect(repository.updateImages).toHaveBeenCalledTimes(1);
    }
  });

  it('a photo turned by its EXIF is not squeezed', async () => {
    const turned = await sized(4032, 2268).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const { sent } = await publish(of(TiktokProvider), 'a.jpg', turned);
    expect(await sharp(sent!.buffer).metadata()).toMatchObject({ width: 1080, height: 1920 });
  });

  it.each([
    [1080, 1920],
    [1920, 1080],
    [1080, 1350],
  ])('%px%p fits and goes out as it was uploaded', async (w, h) => {
    const { media, sent, repository } = await publish(
      of(TiktokProvider),
      'a.jpg',
      await sized(w, h).jpeg().toBuffer()
    );
    expect(media.path).toBe(`${CDN}a.jpg`);
    expect(sent).toBeUndefined();
    expect(repository.updateImages).not.toHaveBeenCalled();
  });

  it('a dropped download is tried again', async () => {
    const file = await sized(943, 2048).jpeg().toBuffer();
    const service = new PostsService(
      { updateImages: jest.fn() } as any,
      ...(Array(11).fill({}) as [any, any, any, any, any, any, any, any, any, any, any])
    );
    (service as any).storage = {
      uploadFile: jest.fn(async () => ({ path: `${CDN}b.jpg`, originalname: 'b.jpg' })),
    };
    (fetchMediaBuffer as jest.Mock)
      .mockReset()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValue(file);
    const { acceptedImages, maxImageSize } = new TiktokProvider();
    const [media] = await service.updateMedia(
      'org-1',
      'post-1',
      [{ id: 'm1', path: `${CDN}a.jpg`, aiGenerated: false }],
      acceptedImages,
      maxImageSize
    );
    expect(media.path).toBe(`${CDN}b.jpg`);
  });

  it('a picture that cannot be read does not stop the others', async () => {
    const file = await sized(943, 2048).jpeg().toBuffer();
    const service = new PostsService(
      { updateImages: jest.fn() } as any,
      ...(Array(11).fill({}) as [any, any, any, any, any, any, any, any, any, any, any])
    );
    (service as any).storage = {
      uploadFile: jest.fn(async () => ({ path: `${CDN}b.jpg`, originalname: 'b.jpg' })),
    };
    (fetchMediaBuffer as jest.Mock).mockReset().mockImplementation(async (url: string) => {
      if (url.endsWith('gone.jpg')) throw new Error('upstream returned 404');
      return file;
    });
    const { acceptedImages, maxImageSize } = new TiktokProvider();
    const media = await service.updateMedia(
      'org-1',
      'post-1',
      ['gone.jpg', 'a.jpg'].map((name) => ({ id: name, path: CDN + name, aiGenerated: false })),
      acceptedImages,
      maxImageSize
    );
    expect(media.map((m: any) => m.path)).toEqual([`${CDN}gone.jpg`, `${CDN}b.jpg`]);
  });

  it('a video is not opened as a picture', async () => {
    (fetchMediaBuffer as jest.Mock).mockClear();
    const { media } = await publish(of(TiktokProvider), 'clip.mp4', Buffer.alloc(0));
    expect(media.path).toBe(`${CDN}clip.mp4`);
    expect(fetchMediaBuffer).not.toHaveBeenCalled();
  });
});

// Each platform names other limits: weight, pixels, or both sides together.
describe('an image over a limit of its platform', () => {
  // Real encoding of large pictures: slower than 5 s on a busy CI runner.
  jest.setTimeout(60_000);
  const MB = 1024 * 1024;
  let heavy: Buffer;
  beforeAll(async () => {
    const [width, height] = [2400, 1800];
    heavy = await sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 97, chromaSubsampling: '4:4:4' })
      .toBuffer();
  });

  it.each([
    [InstagramProvider, 8],
    [InstagramStandaloneProvider, 8],
    [ThreadsProvider, 8],
    [GmbProvider, 5],
    [XProvider, 5],
  ])('%p gets a heavy photo under %p MB, in its own shape', async (Provider, limit) => {
    expect(heavy.length).toBeGreaterThan(8 * MB);
    const { media, sent } = await publish(of(Provider as any), 'a.jpg', heavy);
    expect(media.path).toBe(`${CDN}converted.jpg`);
    expect(sent!.buffer.length).toBeLessThanOrEqual(limit * MB);
    const { width = 0, height = 0 } = await sharp(sent!.buffer).metadata();
    expect(width / height).toBeCloseTo(4 / 3, 1);
  });

  const flat = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#336699' } }).jpeg().toBuffer();

  it('a panorama goes to Telegram with its sides at 10000 together', async () => {
    const { sent } = await publish(of(TelegramProvider), 'a.jpg', await flat(9000, 3000));
    expect(await sharp(sent!.buffer).metadata()).toMatchObject({ width: 7500, height: 2500 });
  });

  it('a 48-megapixel photo goes to Mastodon within its pixel limit', async () => {
    const { sent } = await publish(of(MastodonProvider), 'a.jpg', await flat(8064, 6048));
    const { width = 0, height = 0 } = await sharp(sent!.buffer).metadata();
    expect(width * height).toBeLessThanOrEqual(33_177_600);
    expect(width).toBeGreaterThan(6600);
  });

  it.each([SlackProvider, PinterestProvider])('%p gets a WebP as JPEG', async (Provider) => {
    const { media } = await publish(of(Provider as any), 'a.webp', await picture(false).webp().toBuffer());
    expect(media.path).toBe(`${CDN}converted.jpg`);
  });

  it.each([InstagramProvider, ThreadsProvider, GmbProvider, TelegramProvider, MastodonProvider, XProvider])(
    '%p gets a phone screen as it was uploaded',
    async (Provider) => {
      const { media, sent } = await publish(of(Provider as any), 'a.jpg', await flat(943, 2048));
      expect(media.path).toBe(`${CDN}a.jpg`);
      expect(sent).toBeUndefined();
    }
  );

  it('a GIF keeps its animation where the platform takes GIF', async () => {
    const { sent } = await publish(of(TelegramProvider), 'a.gif', await sharp(await flat(9000, 3000)).gif().toBuffer());
    expect(sent).toBeUndefined();
  });
});

describe('with local storage', () => {
  const env = { ...process.env };
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'accepted-images-'));
    process.env.UPLOAD_DIRECTORY = dir;
    process.env.FRONTEND_URL = 'http://localhost:4200';
    process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY = 'uploads';
  });
  afterEach(async () => {
    process.env = { ...env };
    await rm(dir, { recursive: true, force: true });
  });

  it('the file is read from the disk and converted', async () => {
    (fetchMediaBuffer as jest.Mock).mockReset().mockRejectedValue(new Error('blocked'));
    await writeFile(join(dir, 'a.webp'), await picture(false).webp().toBuffer());
    const uploadFile = jest.fn(async (_: { buffer: Buffer; mimetype: string }) => ({
      path: '/b.jpg',
      originalname: 'b.jpg',
    }));
    const updateImages = jest.fn();
    const service = new PostsService(
      { updateImages } as any,
      ...(Array(11).fill({}) as [any, any, any, any, any, any, any, any, any, any, any])
    );
    (service as any).storage = { uploadFile };
    const [media] = await service.updateMedia(
      'org-1',
      'post-1',
      [{ id: 'm1', path: '/a.webp', aiGenerated: false }],
      ['jpeg']
    );
    expect(uploadFile.mock.calls[0]?.[0].mimetype).toBe('image/jpeg');
    expect(media.path).toBe(dir + '/b.jpg');
    // Stored without the directory: it is added again on every read.
    expect(JSON.parse(updateImages.mock.calls[0][1])[0].path).toBe('/b.jpg');
  });
});

describe('an image the platform takes goes out as it was uploaded', () => {
  it.each([
    [InstagramProvider, 'a.jpg'],
    [InstagramProvider, 'a.jpeg'],
    [InstagramProvider, 'reel.mp4'],
    [ThreadsProvider, 'a.png'],
    [FacebookProvider, 'a.gif'],
    [XProvider, 'a.webp'],
  ])('%p %s', async (Provider, name) => {
    const file = name.endsWith('.mp4')
      ? Buffer.alloc(0)
      : await picture(false).toFormat(name.split('.').pop() as any).toBuffer();
    const { media, sent, repository } = await publish(of(Provider as any), name, file);
    expect(media.path).toBe(CDN + name);
    expect(sent).toBeUndefined();
    expect(repository.updateImages).not.toHaveBeenCalled();
  });
});
