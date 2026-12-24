import { expect, Page, Route, test } from '@playwright/test';
import { openComposer, watchForErrors } from './ui-helpers';

// Uploads in the composer (upstream 480ee7ee, 29478ed6, 66d9ef75, c2d35f94,
// 22f266aa). Two ways a customer lost files without a word:
// - one file of a batch failed: the uploader cleared every file, so the
//   others were saved to the library but never attached to the post;
// - a file finished while another was still uploading: the editor cleared
//   Uppy, and the one still in flight never arrived.
// The stack stores media locally, so each file is one POST /media/upload-server
// and the route below can fail or slow one file by its name.

// 1×1 transparent PNG.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const attached = (page: Page) => page.locator('.sortable-container img');

const files = (page: Page, names: string[]) =>
  page.evaluateHandle(
    ({ names, png }) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      // A distinct lastModified per name keeps Uppy from merging them.
      names.forEach((name, i) =>
        dt.items.add(new File([bytes], name, { type: 'image/png', lastModified: Date.now() + i }))
      );
      return dt;
    },
    { names, png: PNG }
  );

const drop = async (page: Page, names: string[]) => {
  const dataTransfer = await files(page, names);
  const editor = page.locator('.ProseMirror').first();
  await editor.dispatchEvent('dragenter', { dataTransfer });
  await editor.dispatchEvent('drop', { dataTransfer });
};

const paste = async (page: Page, names: string[]) => {
  const dataTransfer = await files(page, names);
  await page.locator('.ProseMirror').first().evaluate((el, clipboardData) => {
    // Attached after construction, as in composer.spec.ts: Firefox drops
    // the clipboard handed to the ClipboardEvent constructor (no files, no
    // text), which a real paste carries.
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: clipboardData });
    el.dispatchEvent(event);
  }, dataTransfer);
};

const nameOf = (route: Route) => route.request().postDataBuffer()?.toString('latin1') ?? '';

// Uppy's own log lines that these scenarios cause on purpose: the failed
// request this test makes. (Its thumbnail queue used to log "file was
// removed before a thumbnail could be generated" too, now that it is off.)
const expectedNoise = (problem: string) =>
  problem.startsWith('500 POST') || problem.includes('This looks like a network error');

test('one file failing keeps the rest of the batch, with a warning', async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watchForErrors(page);
  await page.route('**/media/upload-server', async (route) => {
    if (nameOf(route).includes('broken-')) {
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' });
    }
    // Still uploading when the other file fails.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return route.continue();
  });

  await openComposer(page, 'bluesky', `[stack ui] upload batch ${Date.now()}`);
  await drop(page, [`good-${Date.now()}.png`, `broken-${Date.now()}.png`]);

  await expect(attached(page)).toHaveCount(1);
  await expect(page.getByText('Some files failed to upload', { exact: false })).toBeVisible();
  expect(problems.filter((p) => !expectedNoise(p))).toEqual([]);
});

// A second file dropped while the first was still uploading was refused
// with "Upload current in progress, please wait and then try again", though
// the uploader takes files in parallel.
test('a file dropped while another is uploading is attached too', async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watchForErrors(page);
  await page.route('**/media/upload-server', async (route) => {
    if (nameOf(route).includes('slow-')) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
    return route.continue();
  });
  await openComposer(page, 'bluesky', `[stack ui] drop overlap ${Date.now()}`);
  await drop(page, [`slow-${Date.now()}.png`]);
  await page.waitForTimeout(300);
  await drop(page, [`fast-${Date.now()}.png`]);
  await expect(attached(page)).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByText('Upload current in progress', { exact: false })).toHaveCount(0);
  expect(problems.filter((p) => !expectedNoise(p))).toEqual([]);
});

// The later file finishing first unlocked the composer while the earlier one
// was still uploading: the post could be saved without it.
test('the composer stays locked until every upload has finished', async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watchForErrors(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/media/upload-server', async (route) => {
    if (nameOf(route).includes('slow-')) {
      await held;
    }
    return route.continue();
  });
  await openComposer(page, 'bluesky', `[stack ui] upload lock ${Date.now()}`);
  const save = page.getByRole('button', { name: 'Save as draft' });
  await drop(page, [`slow-${Date.now()}.png`]);
  await page.waitForTimeout(300);
  await drop(page, [`fast-${Date.now()}.png`]);
  await expect(attached(page)).toHaveCount(1, { timeout: 15_000 });
  await page.waitForTimeout(500);
  await expect(save).toBeDisabled();
  release();
  await expect(attached(page)).toHaveCount(2, { timeout: 15_000 });
  await expect(save).toBeEnabled();
  expect(problems.filter((p) => !expectedNoise(p))).toEqual([]);
});

// The Media page refused it the same way, with the same English-only toast.
test('a file dropped on the Media page while another is uploading is saved too', async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watchForErrors(page);
  await page.route('**/media/upload-server', async (route) => {
    if (nameOf(route).includes('slow-')) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
    return route.continue();
  });
  await page.goto('/media');
  // Any element inside the page's drop zone: the drop bubbles up to it. Not
  // the Upload button: its label is hidden while an upload runs.
  const zone = page.getByPlaceholder('Search by file name');
  await zone.waitFor({ state: 'attached', timeout: 15_000 });
  const slow = `slow-${Date.now()}.png`;
  const fast = `fast-${Date.now()}.png`;
  for (const name of [slow, fast]) {
    const dataTransfer = await files(page, [name]);
    await zone.dispatchEvent('dragenter', { dataTransfer });
    await zone.dispatchEvent('drop', { dataTransfer });
    await page.waitForTimeout(300);
  }
  await expect(page.getByText(slow, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(fast, { exact: true })).toBeVisible();
  await expect(page.getByText('Upload current in progress', { exact: false })).toHaveCount(0);
  expect(problems.filter((p) => !expectedNoise(p))).toEqual([]);
});

// The progress bar is Uppy's Dashboard with its file list hidden, so a
// thumbnail it drew was never seen. Drawing one still cost the browser a
// decode of every image, and when the upload finished first, removing the
// file left it in the thumbnail queue: Uppy logged "file was removed before
// a thumbnail could be generated", which failed the paste test below at
// random (Dependabot PR #606, 5 Dec 2026).
test('the progress bar draws no thumbnails nobody sees', async ({ page }) => {
  const problems = watchForErrors(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/media/upload-server', async (route) => {
    await held;
    return route.continue();
  });

  await openComposer(page, 'bluesky', `[stack ui] no thumbnails ${Date.now()}`);
  await drop(page, [`thumb-${Date.now()}.png`]);

  // The file sits in the uploader while its upload is held.
  await expect(page.locator('.uppy-Dashboard-Item')).toHaveCount(1, { timeout: 15_000 });
  await page.waitForTimeout(1000);
  await expect(page.locator('.uppy-Dashboard-Item-previewImg')).toHaveCount(0);

  release();
  await expect(attached(page)).toHaveCount(1, { timeout: 15_000 });
  expect(problems).toEqual([]);
});

// react-dropzone 19.2 added paste-to-upload on its root, which wraps the
// editor: a pasted image went to the uploader twice, once from the editor's
// own paste handler and once from the drop zone.
test('a pasted image is uploaded and attached once', async ({ page }) => {
  const problems = watchForErrors(page);
  let uploads = 0;
  await page.route('**/media/upload-server', (route) => {
    uploads++;
    return route.continue();
  });

  await openComposer(page, 'bluesky', `[stack ui] paste once ${Date.now()}`);
  await paste(page, [`pasted-${Date.now()}.png`]);

  await expect(attached(page)).toHaveCount(1, { timeout: 15_000 });
  // Long enough for a second upload to have started if there was one.
  await page.waitForTimeout(1500);
  await expect(attached(page)).toHaveCount(1);
  expect(uploads).toBe(1);
  expect(problems).toEqual([]);
});

test('a file finishing first does not drop another still uploading', async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watchForErrors(page);
  await page.route('**/media/upload-server', async (route) => {
    if (nameOf(route).includes('slow-')) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
    return route.continue();
  });

  await openComposer(page, 'bluesky', `[stack ui] upload overlap ${Date.now()}`);
  await drop(page, [`slow-${Date.now()}.png`]);
  // A second upload while the first is in flight: a pasted image.
  await page.waitForTimeout(300);
  await paste(page, [`fast-${Date.now()}.png`]);

  await expect(attached(page)).toHaveCount(2, { timeout: 15_000 });
  expect(problems.filter((p) => !expectedNoise(p))).toEqual([]);
});

// A long upload (a big video picked by mistake) could not be stopped; the
// customer had to wait or close the tab.
test('a slow upload can be cancelled, and the next one still works', async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watchForErrors(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/media/upload-server', async (route) => {
    if (nameOf(route).includes('huge-')) {
      // Never finishes on its own: only Cancel ends it.
      await held;
      return route.abort().catch(() => undefined);
    }
    return route.continue();
  });

  try {
    await openComposer(page, 'bluesky', `[stack ui] upload cancel ${Date.now()}`);
    await drop(page, [`huge-${Date.now()}.png`]);

    const cancel = page.getByRole('button', { name: 'Cancel upload' });
    await expect(cancel).toBeVisible();
    await cancel.click();
    await expect(cancel).toHaveCount(0);
    await expect(attached(page)).toHaveCount(0);

    // The composer is not left locked: the next file uploads and attaches.
    await drop(page, [`after-${Date.now()}.png`]);
    await expect(attached(page)).toHaveCount(1, { timeout: 15_000 });
  } finally {
    release();
  }
  expect(problems.filter((p) => !expectedNoise(p))).toEqual([]);
});

// The client let images up to 30 MB through, the server takes 10 MB. JPEG, PNG
// and WebP are shrunk to 1000 px first, so 30 MB is fine for them, but a GIF is
// sent as it is: a 12 MB GIF went all the way to the server and came back as a
// 400.
test('a GIF over 10 MB is refused before it is sent', async ({ page }) => {
  test.setTimeout(60_000);
  const sent: string[] = [];
  await page.route('**/media/upload-server', (route) => {
    sent.push(nameOf(route).slice(0, 40));
    return route.continue();
  });

  await openComposer(page, 'bluesky', `[stack ui] big gif ${Date.now()}`);
  const dataTransfer = await page.evaluateHandle(() => {
    const bytes = new Uint8Array(12 * 1024 * 1024);
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // GIF89a
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], `big-${Date.now()}.gif`, { type: 'image/gif' }));
    return dt;
  });
  const editor = page.locator('.ProseMirror').first();
  await editor.dispatchEvent('dragenter', { dataTransfer });
  await editor.dispatchEvent('drop', { dataTransfer });

  await expect(page.getByText('GIFs can be up to 10 MB', { exact: false })).toBeVisible();
  await page.waitForTimeout(1500);
  expect(sent).toEqual([]);
});

// Every photo was shrunk to 1000 px before upload, below what Instagram asks
// for (1080) and soft on any screen.
test('a large photo is kept at 2048 px, not shrunk to 1000', async ({ page }) => {
  test.setTimeout(60_000);
  await openComposer(page, 'bluesky', `[stack ui] big photo ${Date.now()}`);
  const dataTransfer = await page.evaluateHandle(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 3000;
    canvas.height = 1500;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(0, 0, 3000, 1500);
    const blob: Blob = await new Promise((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.9));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], `wide-${Date.now()}.jpg`, { type: 'image/jpeg' }));
    return dt;
  });
  const editor = page.locator('.ProseMirror').first();
  await editor.dispatchEvent('dragenter', { dataTransfer });
  await editor.dispatchEvent('drop', { dataTransfer });

  const img = attached(page).first();
  await expect(img).toBeAttached({ timeout: 30_000 });
  const width = await img.evaluate(async (el: HTMLImageElement) => {
    const probe = new Image();
    probe.src = el.currentSrc || el.src;
    await probe.decode();
    return probe.naturalWidth;
  });
  expect(width).toBe(2048);
});

// "Post now" clicked while a new file was still uploading sent the post without
// it, and Instagram answered "Should have at least one media" with the picture
// on screen. Nothing may leave the composer until the upload is in the post.
test('the post waits for a file still uploading', async ({ page }) => {
  test.setTimeout(60_000);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/media/upload-server', async (route) => {
    if (nameOf(route).includes('held-')) {
      await held;
    }
    return route.continue();
  });
  const sent: any[] = [];
  await page.route('**/posts/valid', async (route) => {
    sent.push(route.request().postDataJSON());
    // Stops here: the test reads what would have been validated and sent.
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"held by test"}' });
  });

  try {
    await openComposer(page, 'bluesky', `[stack ui] upload lock ${Date.now()}`);
    await drop(page, [`held-${Date.now()}.png`]);

    const addToCalendar = page.getByRole('button', { name: 'Add to calendar' });
    await addToCalendar.hover();
    // "Post now" is a menu shown on hover: found hidden too.
    const postNow = page.getByRole('button', { name: 'Post now', exact: true, includeHidden: true });
    await expect(page.getByRole('button', { name: 'Cancel upload' })).toBeVisible();
    await expect(addToCalendar).toBeDisabled();
    await expect(postNow).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save as Draft' })).toBeDisabled();
    // A click on the disabled button sends nothing.
    await postNow.dispatchEvent('click');
    await page.waitForTimeout(500);
    expect(sent).toEqual([]);
  } finally {
    release();
  }

  await expect(attached(page)).toHaveCount(1, { timeout: 15_000 });
  const addToCalendar = page.getByRole('button', { name: 'Add to calendar' });
  await addToCalendar.hover();
  const postNow = page.getByRole('button', { name: 'Post now', exact: true });
  await expect(postNow).toBeEnabled();
  await postNow.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].posts[0].value[0].image).toHaveLength(1);
});

// One file the composer does not take (a PDF, a HEIC from an iPhone) cancelled
// the whole batch: nothing was uploaded, and the toast named only that file.
// The others go on.
test('a file the composer does not take leaves the rest of the batch', async ({ page }) => {
  test.setTimeout(60_000);
  await openComposer(page, 'bluesky', `[stack ui] mixed batch ${Date.now()}`);
  const stamp = Date.now();
  const dataTransfer = await page.evaluateHandle(
    ({ png, stamp }) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], `a-${stamp}.png`, { type: 'image/png', lastModified: stamp }));
      dt.items.add(new File([bytes], `b-${stamp}.png`, { type: 'image/png', lastModified: stamp + 1 }));
      dt.items.add(new File([new Uint8Array([37, 80, 68, 70])], `c-${stamp}.pdf`, { type: 'application/pdf', lastModified: stamp + 2 }));
      return dt;
    },
    { png: PNG, stamp }
  );
  const editor = page.locator('.ProseMirror').first();
  await editor.dispatchEvent('dragenter', { dataTransfer });
  await editor.dispatchEvent('drop', { dataTransfer });
  await expect(page.getByText(`c-${stamp}.pdf can't be uploaded here`, { exact: false })).toBeVisible();
  await expect(attached(page)).toHaveCount(2, { timeout: 15_000 });
});

// A film saved before its export finished (upstream PR #1860): its first
// bytes say MP4, it has no index (`moov`), and nothing plays it. It was
// uploaded whole, stored, and failed only when the post went out.
const mp4Box = (type: string, size: number) => {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt32BE(size, 0);
  bytes.write(type, 4, 'latin1');
  return bytes;
};
const FTYP = Buffer.from(
  '000000206674797069736f6d0000020069736f6d69736f32617663316d703431',
  'hex'
);
const dropFilm = async (page: Page, name: string, bytes: Buffer) => {
  const dataTransfer = await page.evaluateHandle(
    ({ name, film }) => {
      const dt = new DataTransfer();
      dt.items.add(
        new File([Uint8Array.from(atob(film), (c) => c.charCodeAt(0))], name, {
          type: 'video/mp4',
        })
      );
      return dt;
    },
    { name, film: bytes.toString('base64') }
  );
  const editor = page.locator('.ProseMirror').first();
  await editor.dispatchEvent('dragenter', { dataTransfer });
  await editor.dispatchEvent('drop', { dataTransfer });
};

test('a film without its index is refused before the upload, with the reason', async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watchForErrors(page);
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/media/')) {
      sent.push(request.url());
    }
  });

  await openComposer(page, 'bluesky', `[stack ui] cut film ${Date.now()}`);
  const name = `cut-${Date.now()}.mp4`;
  await dropFilm(page, name, Buffer.concat([FTYP, mp4Box('mdat', 4000)]));

  await expect(
    page.getByText(`${name} is not a complete video`, { exact: false })
  ).toBeVisible();
  expect(sent).toEqual([]);
  await expect(page.locator('.sortable-container video, .sortable-container img')).toHaveCount(0);
  // The uploader's own log of the refusal is the only noise. Firefox prints
  // an Error given to console.error as the word "Error", without its message.
  const uploaderLog = (p: string) =>
    p.includes('has no moov box') ||
    /^console: \[(Postra:upload\] upload failed|Uppy\] \[[\d:]+\]) Error$/.test(p);
  expect(problems.filter((p) => !uploaderLog(p))).toEqual([]);
});

test('a whole film still goes to the server', async ({ page }) => {
  test.setTimeout(60_000);
  await openComposer(page, 'bluesky', `[stack ui] whole film ${Date.now()}`);
  const upload = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().includes('/media/upload-server')
  );
  await dropFilm(
    page,
    `whole-${Date.now()}.mp4`,
    Buffer.concat([FTYP, mp4Box('mdat', 4000), mp4Box('moov', 120)])
  );
  await upload;
  await expect(page.getByText('is not a complete video', { exact: false })).toHaveCount(0);
});
