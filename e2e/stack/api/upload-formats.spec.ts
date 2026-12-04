import { expect, request, test } from '@playwright/test';
import sharp from 'sharp';
import { BACKEND_URL, channelOf, signedIn } from '../helpers';
import { USERS } from '../seed';

// AVIF and TIFF uploaded through the API stayed AVIF and TIFF, and a post
// with them was refused ("File must have a valid extension: .png, .jpg,
// .jpeg, .gif, .webp, or .mp4"): the file sat in the library and could not be
// used. They become JPEG, or PNG with transparency; BMP, which
// the server cannot read, is refused at the upload with the list of types.

const picture = (alpha: boolean) =>
  sharp({ create: { width: 40, height: 30, channels: alpha ? 4 : 3, background: alpha ? { r: 51, g: 102, b: 153, alpha: 0.5 } : '#336699' } });

const draftWith = (path: string) => ({
  type: 'draft',
  shortLink: false,
  date: new Date(Date.now() + 86_400_000).toISOString(),
  tags: [],
  posts: [
    {
      integration: { id: channelOf('a') },
      value: [{ content: '[stack] converted upload', image: [{ id: 'x', path }] }],
      settings: { __type: 'mastodon' },
    },
  ],
});

for (const [name, make, ext] of [
  ['photo.avif', () => picture(false).avif().toBuffer(), 'jpg'],
  ['scan.tiff', () => picture(false).tiff().toBuffer(), 'jpg'],
  ['logo.tiff', () => picture(true).tiff({ compression: 'lzw' }).toBuffer(), 'png'],
] as const) {
  test(`${name} uploaded through the API can go into a post`, async () => {
    const api = await request.newContext({
      baseURL: `${BACKEND_URL}/public/v1/`,
      extraHTTPHeaders: { authorization: USERS.a.apiKey },
    });
    const app = await signedIn('a');
    let mediaId: string | undefined;
    let group: string | undefined;
    try {
      const res = await api.post('upload', { multipart: { file: { name, mimeType: 'application/octet-stream', buffer: await make() } } });
      expect(res.status(), await res.text()).toBe(201);
      const media = (await res.json()) as { id: string; path: string };
      mediaId = media.id;
      expect(media.path).toMatch(new RegExp(`\\.${ext}$`));
      const post = await app.post('/posts', { data: draftWith(media.path) });
      expect(post.status(), await post.text()).toBe(201);
      const { postId } = ((await post.json()) as { postId: string }[])[0];
      group = ((await (await app.get(`/posts/${postId}`)).json()) as { group: string }).group;
    } finally {
      if (group) await app.delete(`/posts/${group}`);
      if (mediaId) await app.delete(`/media/${mediaId}`);
      await app.dispose();
      await api.dispose();
    }
  });
}

test('a BMP is refused at the upload, with the types that work', async () => {
  const api = await request.newContext({
    baseURL: `${BACKEND_URL}/public/v1/`,
    extraHTTPHeaders: { authorization: USERS.a.apiKey },
  });
  const bmp = Buffer.from(
    '424d3a0000000000000036000000280000000100000001000000010018000000000004000000130b0000130b00000000000000000000ff000000',
    'hex'
  );
  const res = await api.post('upload', { multipart: { file: { name: 'old.bmp', mimeType: 'image/bmp', buffer: bmp } } });
  expect(res.status()).toBe(400);
  expect(await res.text()).toContain('Upload PNG, JPEG, GIF, WebP, AVIF, TIFF or MP4');
  await api.dispose();
});
