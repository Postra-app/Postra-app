import { expect, Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openComposer, watchForErrors } from './ui-helpers';

// A video picked on an iPhone is a QuickTime file. The uploader refused it
// ("can't be uploaded here. Upload an image or an MP4 video."), in the
// composer and in the library, although the Studio and the phone app took it.
// The server still admits MP4 only, checked by the file's first bytes, so an
// upload that succeeds here was converted.

const MOV = readFileSync(`${__dirname}/fixtures/iphone-hevc-two-seconds.mov`);

const uploads = (page: Page) => {
  const bodies: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/media/upload-server')) {
      bodies.push(request.postDataBuffer()?.toString('latin1') ?? '');
    }
  });
  return bodies;
};

const events = (page: Page) => {
  const seen: { feature: string; outcome: string; code?: string }[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/telemetry/events')) {
      seen.push(...(request.postDataJSON()?.events ?? []));
    }
  });
  return seen;
};

test('an iPhone video picked in the library is uploaded as an MP4 @safari', async ({ page }) => {
  test.setTimeout(90_000);
  const problems = watchForErrors(page);
  const bodies = uploads(page);
  await page.goto('/media');
  const picker = page.locator('input[type="file"][accept*="image/jpeg"]');
  // Safari turns an iPhone photo into a JPEG only when the list leaves HEIC out.
  await expect(picker).toHaveAttribute('accept', /video\/quicktime/);
  await expect(picker).not.toHaveAttribute('accept', /image\/\*|hei[cf]/);

  const uploaded = page.waitForResponse((r) => r.url().includes('/media/upload-server'));
  const name = `IMG_${Date.now()}`;
  await picker.setInputFiles({ name: `${name}.MOV`, mimeType: 'video/quicktime', buffer: MOV });
  const response = await uploaded;
  expect(response.status()).toBe(201);
  expect((await response.json()).path).toMatch(/\.mp4$/);
  if (bodies[0]) expect(bodies[0]).toContain(`${name}.mp4`);
  await expect(page.getByText("can't be uploaded here", { exact: false })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('an iPhone video dropped on a post is attached, next to a file we refuse @safari', async ({ page }) => {
  test.setTimeout(90_000);
  const seen = events(page);
  await openComposer(page, 'bluesky', `[stack ui] iphone video ${Date.now()}`);
  const dataTransfer = await page.evaluateHandle((mov) => {
    const bytes = Uint8Array.from(atob(mov), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'IMG_0001.MOV', { type: 'video/quicktime' }));
    dt.items.add(new File([new Uint8Array(64)], 'IMG_0002.HEIC', { type: 'image/heic' }));
    return dt;
  }, MOV.toString('base64'));
  const uploaded = page.waitForResponse((r) => r.url().includes('/media/upload-server'));
  const editor = page.locator('.ProseMirror').first();
  await editor.dispatchEvent('dragenter', { dataTransfer });
  await editor.dispatchEvent('drop', { dataTransfer });
  expect((await uploaded).status()).toBe(201);
  await expect(page.locator('.sortable-container video')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByText("IMG_0002.HEIC can't be uploaded here", { exact: false })).toBeVisible();

  // The log says which of our checks refused a file; it used to say "Error".
  await expect
    .poll(() => seen.filter((e) => e.feature === 'media.upload.browser').map((e) => `${e.outcome} ${e.code ?? ''}`.trim()), {
      timeout: 10_000,
    })
    .toEqual(expect.arrayContaining(['rejected TYPE_NOT_ALLOWED:image_heic', 'ok']));
});

test('a .mov that is not a video says so, and the next upload works @safari', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/media');
  const picker = page.locator('input[type="file"][accept*="image/jpeg"]');
  await picker.setInputFiles({
    name: 'broken.MOV',
    mimeType: 'video/quicktime',
    buffer: Buffer.from('not a video'),
  });
  await expect(page.getByText('broken.MOV could not be converted to MP4', { exact: false })).toBeVisible();
  await expect(page.getByText('Upload failed - please try again.')).toHaveCount(0);

  const uploaded = page.waitForResponse((r) => r.url().includes('/media/upload-server'));
  await picker.setInputFiles({ name: 'IMG_0003.MOV', mimeType: 'video/quicktime', buffer: MOV });
  expect((await uploaded).status()).toBe(201);
});

// Each dropped file is an upload of its own, so one is still being converted
// while the checks of the other run.
test('two iPhone videos dropped together are both attached @safari', async ({ page }) => {
  test.setTimeout(90_000);
  await openComposer(page, 'bluesky', `[stack ui] two iphone videos ${Date.now()}`);
  const dataTransfer = await page.evaluateHandle((mov) => {
    const bytes = Uint8Array.from(atob(mov), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    for (const name of ['IMG_0004.MOV', 'IMG_0005.MOV']) {
      dt.items.add(new File([bytes], name, { type: 'video/quicktime' }));
    }
    return dt;
  }, MOV.toString('base64'));
  const editor = page.locator('.ProseMirror').first();
  await editor.dispatchEvent('dragenter', { dataTransfer });
  await editor.dispatchEvent('drop', { dataTransfer });
  await expect(page.locator('.sortable-container video')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByText("can't be uploaded here", { exact: false })).toHaveCount(0);
});
