import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { database, signedIn } from '../helpers';

// One video put together from clips of the library, by the server's own
// ffmpeg: the clips in order, a part of one, a line of text, an end card.
// The assistant's assembleVideoTool and the editor's "Join clips" start the
// same job (POST /media/video-montage/start).
const MP4 = readFileSync(join(__dirname, '../ui/fixtures/two-seconds.mp4'));

const upload = async (
  api: Awaited<ReturnType<typeof signedIn>>,
  name: string
) => {
  const res = await api.post('/media/upload-simple', {
    multipart: { file: { name, mimeType: 'video/mp4', buffer: MP4 } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { id: string; path: string };
};

// One video at a time per workspace, and the UI test of Join clips uses this
// workspace too: when its video is being made, wait for the turn.
const startWhenFree = async (
  api: Awaited<ReturnType<typeof signedIn>>,
  data: unknown
) => {
  for (let tries = 0; ; tries++) {
    const res = await api.post('/media/video-montage/start', { data });
    if (res.status() !== 409 || tries >= 30) return res;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
};

const probe = (file: string) =>
  JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=codec_type,codec_name,width,height,pix_fmt',
      '-of',
      'json',
      file,
    ]).toString()
  ) as {
    format: { duration: string };
    streams: Record<string, string | number>[];
  };

// Text is burned in through libass. CI's ffmpeg and the app image's have it;
// Homebrew's default build does not, and there the job could only fail.
const hasLibass = () =>
  / ass /.test(
    execFileSync('ffmpeg', ['-hide_banner', '-filters'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString()
  );

// The job's status; a failed job ends the wait at once with its message.
const statusOf = async (
  api: Awaited<ReturnType<typeof signedIn>>,
  id: string
) => {
  const result = await (
    await api.post('/media/video-montage/result', { data: { id } })
  ).json();
  expect(result.status, JSON.stringify(result)).not.toBe('failed');
  return result;
};

test('three parts and an end card become one video in the library, with a notification', async () => {
  test.skip(
    !process.env.CI && !hasLibass(),
    'this ffmpeg was built without libass'
  );
  test.setTimeout(180_000);
  const api = await signedIn('a');
  const prisma = database();
  const made: string[] = [];
  try {
    const first = await upload(api, `montage-a-${Date.now()}.mp4`);
    const second = await upload(api, `montage-b-${Date.now()}.mp4`);
    made.push(first.id, second.id);
    const before = new Date();

    const start = await startWhenFree(api, {
      output: 'vertical',
      clips: [
        { id: first.id },
        {
          path: second.path,
          start: 0.5,
          end: 1.5,
          caption: 'Open late on Fridays',
        },
        { id: first.id, start: 1 },
      ],
      endCard: { text: 'example.com', seconds: 2 },
    });
    expect(start.status(), await start.text()).toBe(200);
    const started = await start.json();
    // 2 + 1 + 1 + the card's 2
    expect(started).toMatchObject({ status: 'started', seconds: 6 });

    // One at a time per workspace: a second request while this one runs.
    const busy = await api.post('/media/video-montage/start', {
      data: { output: 'vertical', clips: [{ id: first.id }] },
    });
    expect(busy.status(), await busy.text()).toBe(409);

    let result: any;
    await expect
      .poll(
        async () => {
          result = await statusOf(api, started.id);
          return result.status;
        },
        { timeout: 120_000, intervals: [1000] }
      )
      .toBe('done');
    made.push(result.media.id);

    const row = await prisma.media.findUniqueOrThrow({
      where: { id: result.media.id },
    });
    expect(row.type).toBe('video');
    expect(row.fileSize).toBeGreaterThan(10_000);
    expect(row.aiGenerated).toBe(false);

    const rel = row.path.slice(`${process.env.FRONTEND_URL}/uploads/`.length);
    const file = probe(join(process.env.UPLOAD_DIRECTORY!, rel));
    const video = file.streams.find((stream) => stream.codec_type === 'video')!;
    const audio = file.streams.find((stream) => stream.codec_type === 'audio')!;
    expect(video).toMatchObject({
      codec_name: 'h264',
      width: 1080,
      height: 1920,
      pix_fmt: 'yuv420p',
    });
    expect(audio).toMatchObject({ codec_name: 'aac' });
    // Every frame says the same colours, whatever the clips said: the parts
    // are joined as they are, so a part of its own colours would stay so.
    const colours = new Set(
      execFileSync('ffprobe', [
        ...['-v', 'error', '-select_streams', 'v:0'],
        ...['-show_entries', 'frame=color_space,color_primaries,color_transfer'],
        ...['-of', 'csv=p=0', join(process.env.UPLOAD_DIRECTORY!, rel)],
      ])
        .toString()
        .split('\n')
        .map((line) => line.replace(/,+$/, ''))
        .filter(Boolean)
    );
    expect([...colours]).toEqual(['bt709,bt709,bt709']);
    expect(Number(file.format.duration)).toBeGreaterThan(5.8);
    expect(Number(file.format.duration)).toBeLessThan(6.3);

    const notice = await prisma.notifications.findFirst({
      where: {
        createdAt: { gte: before },
        content: 'Your video is ready. It is in your media library.',
      },
    });
    expect(notice).not.toBeNull();

    // The workspace is free again.
    const again = await startWhenFree(api, {
      clips: [{ id: first.id, end: 1 }],
    });
    expect(again.status(), await again.text()).toBe(200);
    const next = await again.json();
    // No shape asked for: the clip's own (the fixture is 160×90).
    expect(next.output).toBe('horizontal');
    await expect
      .poll(async () => (await statusOf(api, next.id)).status, {
        timeout: 120_000,
        intervals: [1000],
      })
      .toBe('done');
    made.push(
      (
        await (
          await api.post('/media/video-montage/result', {
            data: { id: next.id },
          })
        ).json()
      ).media.id
    );
  } finally {
    for (const id of made) await api.delete(`/media/${id}`);
    await api.dispose();
    await prisma.$disconnect();
  }
});

// No text, so this one also runs where ffmpeg has no libass.
test('two joined clips have a picture from the very first moment', async () => {
  test.setTimeout(120_000);
  const api = await signedIn('a');
  const made: string[] = [];
  try {
    const clip = await upload(api, `montage-start-${Date.now()}.mp4`);
    made.push(clip.id);
    const start = await startWhenFree(api, {
      output: 'vertical',
      clips: [{ id: clip.id }, { id: clip.id }],
    });
    expect(start.status(), await start.text()).toBe(200);
    const { id } = await start.json();
    let result: any;
    await expect
      .poll(
        async () => {
          result = await statusOf(api, id);
          return result.status;
        },
        { timeout: 90_000, intervals: [1000] }
      )
      .toBe('done');
    made.push(result.media.id);

    // A player that shows the first frame before it plays had nothing to show
    // when the picture began 23 ms after the sound.
    const rel = String(result.media.path).split('/uploads/')[1];
    const starts = execFileSync('ffprobe', [
      ...['-v', 'error', '-show_entries', 'stream=codec_type,start_time'],
      ...['-of', 'csv=p=0', join(process.env.UPLOAD_DIRECTORY!, rel)],
    ])
      .toString()
      .trim()
      .split('\n')
      .sort();
    expect(starts).toEqual(['audio,0.000000', 'video,0.000000']);
  } finally {
    for (const id of made) await api.delete(`/media/${id}`);
    await api.dispose();
  }
});

test("another workspace's clip is refused like one that does not exist, and its job is not there to ask about", async () => {
  test.setTimeout(120_000);
  const a = await signedIn('a');
  const b = await signedIn('b');
  let own: { id: string; path: string } | undefined;
  let theirs: { id: string; path: string } | undefined;
  try {
    own = await upload(a, `montage-own-${Date.now()}.mp4`);
    theirs = await upload(b, `montage-theirs-${Date.now()}.mp4`);

    const byId = await a.post('/media/video-montage/start', {
      data: { output: 'vertical', clips: [{ id: own.id }, { id: theirs.id }] },
    });
    expect(byId.status(), await byId.text()).toBe(404);
    const unknown = await a.post('/media/video-montage/start', {
      data: {
        output: 'vertical',
        clips: [{ id: own.id }, { id: 'no-such-id' }],
      },
    });
    expect(unknown.status()).toBe(404);
    expect((await byId.json()).message).toBe((await unknown.json()).message);

    const byPath = await a.post('/media/video-montage/start', {
      data: { output: 'vertical', clips: [{ path: theirs.path }] },
    });
    expect(byPath.status(), await byPath.text()).toBe(404);

    // Nothing was started for A: its next video is not "busy".
    const start = await b.post('/media/video-montage/start', {
      data: { output: 'vertical', clips: [{ id: theirs.id, end: 1 }] },
    });
    expect(start.status(), await start.text()).toBe(200);
    const { id } = await start.json();
    const asked = await a.post('/media/video-montage/result', { data: { id } });
    expect(await asked.json()).toEqual({ status: 'none' });
    await expect
      .poll(async () => (await statusOf(b, id)).status, {
        timeout: 90_000,
        intervals: [1000],
      })
      .toBe('done');
    const done = await (
      await b.post('/media/video-montage/result', { data: { id } })
    ).json();
    await b.delete(`/media/${done.media.id}`);
  } finally {
    if (own) await a.delete(`/media/${own.id}`);
    if (theirs) await b.delete(`/media/${theirs.id}`);
    await a.dispose();
    await b.dispose();
  }
});

test('a request that cannot be made says what to change', async () => {
  const api = await signedIn('a');
  let clip: { id: string; path: string } | undefined;
  let fake: string | undefined;
  try {
    clip = await upload(api, `montage-check-${Date.now()}.mp4`);
    const past = await api.post('/media/video-montage/start', {
      data: { output: 'vertical', clips: [{ id: clip.id, start: 30 }] },
    });
    expect(past.status()).toBe(400);
    expect((await past.json()).message).toMatch(
      /^Clip 1 is 2(\.\d+)? s long; it cannot start at 30 s\.$/
    );

    const none = await api.post('/media/video-montage/start', {
      data: { output: 'vertical', clips: [] },
    });
    expect(none.status()).toBe(400);

    const card = await api.post('/media/video-montage/start', {
      data: { output: 'vertical', clips: [{ id: clip.id }], endCard: {} },
    });
    expect(card.status()).toBe(400);
    expect((await card.json()).message).toBe(
      'An end card needs a logo in the Brand Kit or a line of text.'
    );

    // Plain JSON: text that is not text is a 400, not a crash.
    const typed = await api.post('/media/video-montage/start', {
      data: { clips: [{ id: clip.id, caption: 1 }] },
    });
    expect(typed.status()).toBe(400);
    expect((await typed.json()).message).toBe(
      'Clip 1: the text on the video must be text.'
    );

    // A list of files saved as .mp4: ffmpeg would read it as "concat" and
    // open what it names. Either the upload refuses it or the start does;
    // no video is made from it.
    const list = await api.post('/media/upload-simple', {
      multipart: {
        file: {
          name: `montage-list-${Date.now()}.mp4`,
          mimeType: 'video/mp4',
          buffer: Buffer.from(`ffconcat version 1.0\nfile '/etc/hostname'\n`),
        },
      },
    });
    if (list.status() === 201) {
      fake = (await list.json()).id as string;
      const started = await api.post('/media/video-montage/start', {
        data: { clips: [{ id: fake }] },
      });
      expect(started.status(), await started.text()).toBe(400);
    } else {
      expect(list.status()).toBeGreaterThanOrEqual(400);
      expect(list.status()).toBeLessThan(500);
    }
  } finally {
    if (clip) await api.delete(`/media/${clip.id}`);
    if (fake) await api.delete(`/media/${fake}`);
    await api.dispose();
  }
});
