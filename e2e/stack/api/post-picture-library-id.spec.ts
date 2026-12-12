import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { database, signedIn, throwawayOrg } from '../helpers';

// The assistant names a picture by its address and the post was saved with a
// made-up id. "Edit design" then answered that the design was no longer in
// the library, and the post lost the mark that says a picture came from AI.

const prisma = database();
test.afterAll(async () => {
  await prisma.$disconnect();
});

const picture = () =>
  sharp({ create: { width: 64, height: 64, channels: 3, background: '#336699' } }).png().toBuffer();

test('a picture with a made-up id is found by its address, for its own organisation only', async () => {
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1 });
  const stranger = await signedIn('b');
  try {
    const uploaded = await (
      await org.api.post('/media/upload-simple', {
        multipart: { file: { name: 'made-by-ai.png', mimeType: 'image/png', buffer: await picture() } },
      })
    ).json();
    await prisma.media.update({ where: { id: uploaded.id }, data: { aiGenerated: true } });

    const created = await org.api.post('/posts', {
      data: {
        type: 'draft',
        shortLink: false,
        date: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        tags: [],
        posts: [
          {
            integration: { id: org.channelIds[0] },
            value: [{ content: '[stack] picture id', image: [{ id: 'iTByqfiS3g', path: uploaded.path }] }],
            settings: { __type: 'bluesky' },
          },
        ],
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const [{ postId }] = await created.json();
    const { group, image } = await prisma.post.findUniqueOrThrow({ where: { id: postId } });
    expect(JSON.parse(image!)[0].id, 'saved under the id of the library').toBe(uploaded.id);

    // A post from before, saved as it came.
    await prisma.post.update({
      where: { id: postId },
      data: { image: JSON.stringify([{ id: 'iTByqfiS3g', path: uploaded.path }]) },
    });

    // The editor gets the library's id and the AI mark.
    const read = async () => (await (await org.api.get(`/posts/group/${group}`)).json()).posts[0].image[0];
    expect(await read()).toMatchObject({ id: uploaded.id, path: uploaded.path, aiGenerated: true });

    // "Edit design" on a post the assistant opened, not saved yet.
    const open = `/media/iTByqfiS3g?path=${encodeURIComponent(uploaded.path)}`;
    const opened = await org.api.get(open);
    expect(opened.status()).toBe(200);
    expect((await opened.json()).id).toBe(uploaded.id);
    expect((await org.api.get('/media/iTByqfiS3g')).status()).toBe(404);
    expect((await stranger.get(open)).status(), 'another organisation').toBe(404);

    // Deleted from the library: nothing to edit, the mark stays.
    await prisma.media.update({ where: { id: uploaded.id }, data: { deletedAt: new Date() } });
    expect((await org.api.get(open)).status()).toBe(404);
    expect(await read()).toMatchObject({ id: 'iTByqfiS3g', aiGenerated: true });
  } finally {
    await stranger.dispose();
    await org.remove();
  }
});
