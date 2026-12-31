import { readFileSync } from 'fs';
import { Download, expect, Page, test } from '@playwright/test';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import sharp from 'sharp';
import { watchForErrors } from './ui-helpers';

// Studio → Video: the goals screen leads to each tool, Photos → video makes a
// clip as long as the seconds per photo say, and Cancel stops a render without
// leaving a clip or an upload behind. Chromium only: WebKit's encoder is
// covered by studio-video-export.spec.ts.

test.use({ viewport: { width: 1440, height: 900 } });

const photos = (count: number) =>
  Promise.all(
    Array.from({ length: count }, async (_, i) => ({
      name: `slide-${i}.jpg`,
      mimeType: 'image/jpeg',
      buffer: await sharp({
        create: { width: 800, height: 800, channels: 3, background: { r: 40 + i * 30, g: 120, b: 200 - i * 20 } },
      })
        .jpeg()
        .toBuffer(),
    }))
  );

const slideshow = async (page: Page, count: number) => {
  await page.goto('/studio?mode=video');
  await page.getByRole('button', { name: /^Photos → Reels/ }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add photos (0/10)' }).click({ timeout: 30_000 });
  await (await chooser).setFiles(await photos(count));
  await expect(page.getByRole('button', { name: `Add photos (${count}/10)` })).toBeVisible();
  // The smallest frame keeps the render short.
  await page.locator('select:has(option[value="square-1-1"])').selectOption('square-1-1');
};

// What Studio told us about its own work: a render never reaches the API, so
// its start and its end are known only from these reports.
const studioReports = (page: Page) => {
  const events: { feature: string; outcome: string; code?: string }[] = [];
  page.on('request', (request) => {
    if (!request.url().endsWith('/telemetry/events')) return;
    events.push(...JSON.parse(request.postData() ?? '{"events":[]}').events);
  });
  return (...features: string[]) =>
    events
      .filter(({ feature, code }) => features.includes(feature) || features.includes(`${feature}:${code}`))
      .map(({ feature, outcome, code }) => [feature, outcome, code].filter(Boolean).join(' '));
};
const RENDER = ['studio.start:studio.video.slideshow', 'studio.video.slideshow'];

const seconds = (page: Page) => page.locator('select:has(option[value="1.5"])');
const build = (page: Page) => page.getByRole('button', { name: 'Build video from photos' });

const duration = async (download: Download) => {
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  const input = new Input({ source: new BufferSource(Buffer.concat(chunks)), formats: ALL_FORMATS });
  return input.computeDuration();
};

test('the goals screen opens each tool', async ({ page }) => {
  const problems = watchForErrors(page);
  // Stock B-roll searches as it opens; the stack has no Pixabay.
  await page.route('**/api/media/pixabay-videos?*', (route) => route.fulfill({ json: { hits: [] } }));
  await page.goto('/studio?mode=video');
  const goals = page.getByText('What do you want to make?', { exact: true });
  await expect(goals).toBeVisible({ timeout: 30_000 });

  const cases: [RegExp, () => Promise<void>, boolean][] = [
    [/^Photos → Reels/, () => expect(page.getByRole('button', { name: 'Add photos (0/10)' })).toBeVisible(), false],
    [/^Trim a video/, () => expect(page.getByText('Choose a video file to get started.')).toBeVisible(), true],
    [/^Add captions/, () => expect(page.getByText('Choose a video to caption.')).toBeVisible(), true],
    [/^Text on video/, () => expect(page.getByPlaceholder('Text on video')).toBeVisible(), false],
    [
      /^Find stock B-roll/,
      () => expect(page.getByPlaceholder('e.g. nature timelapse, city street, ocean')).toBeVisible(),
      false,
    ],
    // Resize opened on a line of text while Trim and Captions opened the
    // picker.
    [/^Resize for platforms/, () => expect(page.getByText('Choose a video to resize.')).toBeVisible(), true],
    [/^Join clips\s*Several/, () => expect(page.getByRole('button', { name: 'Add a clip (0/10)' })).toBeVisible(), false],
  ];
  for (const [card, shows, asksForClip] of cases) {
    // Trim, captions and resize need a clip: they open the file picker at once.
    const chooser = asksForClip ? page.waitForEvent('filechooser') : null;
    await page.getByRole('button', { name: card }).click();
    await expect(goals).toBeHidden();
    await shows();
    if (chooser) await chooser;
    await page.getByTitle('What do you want to make? - back to goals').click();
    await expect(goals).toBeVisible();
  }
  expect(problems).toEqual([]);
});

test('Photos → video: Seconds/photo sets how long the clip is', async ({ page }) => {
  test.setTimeout(180_000);
  const problems = watchForErrors(page);
  const reports = studioReports(page);
  await slideshow(page, 2);
  for (const [value, expected] of [
    ['1.5', 3],
    ['4', 8],
  ] as const) {
    await seconds(page).selectOption(value);
    await build(page).click();
    const link = page.getByRole('link', { name: 'Download', exact: true });
    await expect(link).toBeVisible({ timeout: 120_000 });
    const download = page.waitForEvent('download');
    await link.click();
    expect(await duration(await download)).toBeCloseTo(expected, 0);
  }
  const once = ['studio.start ok studio.video.slideshow', 'studio.video.slideshow ok'];
  await expect.poll(() => reports(...RENDER)).toEqual([...once, ...once]);
  expect(reports('studio.tool.open:video.slideshow')).toHaveLength(1);
  expect(problems).toEqual([]);
});

test('Photos → video: Cancel stops the render and leaves no clip and no upload', async ({ page }) => {
  test.setTimeout(90_000);
  const problems = watchForErrors(page);
  const uploads: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/media')) uploads.push(r.url());
  });
  const reports = studioReports(page);
  await slideshow(page, 10);
  await seconds(page).selectOption('4');
  await build(page).click();
  await expect(page.getByRole('button', { name: /^Building video…/ })).toBeVisible();
  // Firefox keeps re-laying out the button while it renders, so Playwright
  // never sees it "stable"; the click itself works (3/3 in Firefox).
  await page.getByRole('button', { name: 'Cancel', exact: true }).click({ force: true });
  await expect(build(page)).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  // Long enough for a render that kept going in the background to land.
  await page.waitForTimeout(5_000);
  await expect(page.getByRole('link', { name: 'Download', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save to library' })).toHaveCount(0);
  expect(uploads).toEqual([]);
  // Called off by the customer: an end of its own, not a failure.
  expect(reports(...RENDER)).toEqual([
    'studio.start ok studio.video.slideshow',
    'studio.video.slideshow rejected Cancelled',
  ]);
  expect(problems).toEqual([]);
});

// Resize with no clip parks itself until a clip is picked. With the picker
// closed and Trim chosen from the goals instead, the clip loaded next jumped
// to Resize.
test('a goal chosen after a cancelled picker is the one the clip opens in', async ({ page }) => {
  await page.goto('/studio?mode=video');
  const goals = page.getByText('What do you want to make?', { exact: true });
  await expect(goals).toBeVisible({ timeout: 30_000 });
  const first = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^Resize for platforms/ }).click();
  await first;
  await page.getByTitle('What do you want to make? - back to goals').click();
  await expect(goals).toBeVisible();
  const second = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^Trim a video/ }).click();
  await (await second).setFiles({
    name: 'tone.webm',
    mimeType: 'video/webm',
    buffer: readFileSync(`${__dirname}/fixtures/tone-two-seconds.webm`),
  });
  await expect(page.getByText(/^End: [12]\.\d\ds$/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Export 4 formats', exact: true })).toBeHidden();
});

// After making a video from new photos, Trim and Text still showed the clip
// from before, with no way to bring the new one over. It goes there in one
// click now.
test('a video made from photos replaces the clip open in Trim and Text', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/studio?mode=video');
  await page
    .locator('input[type="file"][accept="video/*"]')
    .first()
    .setInputFiles({
      name: 'earlier.webm',
      mimeType: 'video/webm',
      buffer: readFileSync(`${__dirname}/fixtures/tone-two-seconds.webm`),
    });
  await page.getByRole('button', { name: 'Trim', exact: true }).click();
  await expect(page.getByTitle('earlier.webm')).toBeVisible({ timeout: 30_000 });

  await page.getByRole('button', { name: /Photos → video/ }).first().click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add photos (0/10)' }).click({ timeout: 30_000 });
  await (await chooser).setFiles(await photos(2));
  await page.locator('select:has(option[value="square-1-1"])').selectOption('square-1-1');
  await seconds(page).selectOption('1.5');
  await build(page).click();
  const edit = page.getByRole('button', { name: 'Trim or add text', exact: true });
  await expect(edit).toBeVisible({ timeout: 120_000 });
  await edit.click();

  await expect(page.getByTitle(/^postra-slideshow-\d+\.mp4$/)).toBeVisible();
  await expect(page.getByTitle('earlier.webm')).toHaveCount(0);
  await page.getByRole('button', { name: 'Text', exact: true }).click();
  await expect(page.getByText(/postra-slideshow-\d+\.mp4/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Burn text into video' })).toBeEnabled();
});
