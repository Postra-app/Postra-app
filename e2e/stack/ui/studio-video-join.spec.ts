import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { watchForErrors } from './ui-helpers';

// Studio → Video → Join clips: two clips from the library, one cut to a part
// and given a line of text, become one video in the library. The server
// puts it together with its own ffmpeg; the tab describes it and waits.

test.use({ viewport: { width: 1440, height: 900 } });

const MP4 = readFileSync(join(__dirname, 'fixtures/two-seconds.mp4'));

// Text is burned in through libass. CI's ffmpeg and the app image's have it;
// Homebrew's default build does not, and there the job could only fail.
const hasLibass = () =>
  / ass /.test(
    execFileSync('ffmpeg', ['-hide_banner', '-filters'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString()
  );

test('two library clips are joined into one video, in the order and with the parts chosen', async ({
  page,
}) => {
  test.skip(
    !process.env.CI && !hasLibass(),
    'this ffmpeg was built without libass'
  );
  test.setTimeout(180_000);
  const problems = watchForErrors(page);
  const uploaded: string[] = [];
  try {
    for (const name of ['join-first', 'join-second']) {
      const res = await page.request.post('/api/media/upload-simple', {
        multipart: {
          file: {
            name: `${name}-${Date.now()}.mp4`,
            mimeType: 'video/mp4',
            buffer: MP4,
          },
        },
      });
      expect(res.status(), await res.text()).toBe(201);
      uploaded.push((await res.json()).id);
    }

    // Tests running beside this one put clips of their own in the same
    // library, so the picker is shown these two only.
    const mine = [...uploaded];
    await page.route(/\/api\/media\?/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.results = body.results.filter((m: { id: string }) =>
        mine.includes(m.id)
      );
      await route.fulfill({ response, json: body });
    });

    await page.goto('/studio?mode=video');
    await page
      .getByRole('button', { name: /^Join clips\s*Several/ })
      .click({ timeout: 30_000 });
    const tab = page.getByTestId('video-join');
    const add = (count: number) =>
      tab.getByRole('button', { name: `Add a clip (${count}/10)` });

    // Nothing to join yet.
    await expect(
      tab.getByRole('button', { name: 'Join clips', exact: true })
    ).toBeDisabled();

    // The library lists the newest first.
    for (const count of [0, 1]) {
      await add(count).click();
      await expect(page.getByTitle('Edit this clip')).toHaveCount(2);
      await page.getByTitle('Edit this clip').nth(1 - count).click();
      await expect(add(count + 1)).toBeVisible();
    }
    await expect(tab.getByTestId('video-join-clip')).toHaveCount(2);

    // An end before the start is stopped in the form, with the clip's number.
    await tab.getByLabel('Clip 2: start, in seconds').fill('1,5');
    await tab.getByLabel('Clip 2: end, in seconds').fill('0.5');
    await tab.getByRole('button', { name: 'Join clips', exact: true }).click();
    await expect(
      page.getByText('Clip 2: the end must be after the start.')
    ).toBeVisible();

    await tab.getByLabel('Clip 2: start, in seconds').fill('0,5');
    await tab.getByLabel('Clip 2: end, in seconds').fill('1.5');
    await tab
      .getByLabel('Clip 2: text on the video')
      .fill('Open late on Fridays');
    // One video at a time per workspace, and the API tests of the same
    // workspace run beside this one: when theirs is being made, the answer
    // is "wait", and the form is as it was.
    const result = page.waitForResponse(
      async (res) =>
        res.url().endsWith('/media/video-montage/result') &&
        (await res.json()).status === 'done',
      { timeout: 170_000 }
    );
    let asked: { clips: { id: string }[] } = { clips: [] };
    await expect(async () => {
      const answer = page.waitForResponse((res) =>
        res.url().endsWith('/media/video-montage/start')
      );
      await tab
        .getByRole('button', { name: 'Join clips', exact: true })
        .click();
      expect((await answer).status()).toBe(200);
      asked = (await answer).request().postDataJSON();
    }).toPass({ timeout: 90_000, intervals: [3_000] });
    expect(asked.clips.map((clip) => clip.id)).toEqual(mine);
    await expect(tab.getByRole('status')).toContainText(
      'Putting your video together'
    );
    await expect(
      page
        .getByText('Your video is ready. It is in your media library.')
        .first()
    ).toBeVisible({
      timeout: 120_000,
    });

    const made = (await (await result).json()).media;
    uploaded.push(made.id);
    const rel = made.path.slice(`${process.env.FRONTEND_URL}/uploads/`.length);
    const probe = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration:stream=codec_type,width,height',
        '-of',
        'json',
        join(process.env.UPLOAD_DIRECTORY!, rel),
      ]).toString()
    );
    // The whole first clip (2 s) and one second of the second; the fixture
    // is horizontal and no shape was picked.
    expect(Number(probe.format.duration)).toBeGreaterThan(2.8);
    expect(Number(probe.format.duration)).toBeLessThan(3.3);
    expect(
      probe.streams.find(
        (s: { codec_type: string }) => s.codec_type === 'video'
      )
    ).toMatchObject({
      width: 1920,
      height: 1080,
    });
    // The "wait" answers above are the browser's 409 lines, and expected.
    expect(problems.filter((line) => !/\b409\b/.test(line))).toEqual([]);
  } finally {
    for (const id of uploaded) await page.request.delete(`/api/media/${id}`);
  }
});
