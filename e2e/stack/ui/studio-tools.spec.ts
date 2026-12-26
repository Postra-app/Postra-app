import { expect, Page, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';
import sharp from 'sharp';
import { watchForErrors } from './ui-helpers';

// Every Graphics tool in Studio, the way a customer reaches it, under
// the enforced Content-Security-Policy (the stack proxy serves nginx.conf's).
// One test per tool on a fresh canvas, so one broken tool cannot hide the
// rest. Each fails on a console error, a response of 400 or more, or a
// violation of either enforced policy (nginx's and the nonce one).

test.use({ viewport: { width: 1440, height: 900 } });

const photo = () =>
  sharp({
    create: { width: 640, height: 480, channels: 3, background: { r: 40, g: 120, b: 200 } },
  })
    .composite([
      {
        input: Buffer.from(
          '<svg width="640" height="480"><circle cx="320" cy="240" r="140" fill="#f5c542"/></svg>'
        ),
      },
    ])
    .jpeg()
    .toBuffer();

// The inspector's W or H field for the selected object.
const inspectorValue = (page: Page, label: 'W' | 'H') =>
  page.evaluate((label) => {
    const tag = [...document.querySelectorAll('span, label, div')].find(
      (e) => e.childElementCount === 0 && e.textContent?.trim() === label
    );
    const input = tag?.parentElement?.querySelector('input') as HTMLInputElement | null;
    return Number(input?.value ?? 0);
  }, label);

const studio = async (page: Page) => {
  await page.addInitScript(() => {
    (window as any).__violations = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as any).__violations.push(`${e.effectiveDirective} ${e.blockedURI}`)
    );
  });
  const problems = watchForErrors(page);
  page.setDefaultTimeout(15_000);
  await page.goto('/studio');
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /Blank canvas/ }).click();

  const tool = (name: string) => page.getByRole('button', { name, exact: true }).first();
  // The rail buttons toggle their drawer: open one only when it is not on.
  const open = async (name: string) => {
    if ((await tool(name).getAttribute('aria-pressed')) !== 'true') await tool(name).click();
  };
  const layers = async () => {
    await open('Layers');
    await expect(
      page.getByText(/Top of the list is the front of the design|No layers\. Add text, shape or image first\./)
    ).toBeVisible();
    await page.waitForTimeout(300);
    return page.getByRole('button', { name: /^(Hide|Show)$/ }).count();
  };
  const clean = async () => {
    const violations: string[] = await page.evaluate(() => (window as any).__violations);
    expect(
      [...problems, ...violations.map((v) => `csp: ${v}`)]
        // The stack's fake stock photos come over http from localhost;
        // real ones come over https, which img-src allows.
        .filter((p) => !p.includes('localhost:58080'))
    ).toEqual([]);
  };
  const toasts = async () => (await page.getByRole('status').allInnerTexts()).join(' ');
  const uploadPhoto = async () => {
    await open('Images');
    const uploaded = page.waitForResponse(
      (r) => r.url().includes('/media/upload-simple') && r.request().method() === 'POST'
    );
    await page.locator('input[type="file"]').first().setInputFiles({
      name: 'studio-tools.jpg',
      mimeType: 'image/jpeg',
      buffer: await photo(),
    });
    expect((await uploaded).status()).toBe(201);
    await page.waitForTimeout(1500);
  };
  return { tool, open, layers, clean, toasts, uploadPhoto };
};

test('Text, Shapes and Icons each add a layer', async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await page.waitForTimeout(800);
  expect(await s.layers()).toBe(1);
  await s.open('Shapes');
  await page.getByRole('button', { name: /Rectangle/i }).first().click();
  expect(await s.layers()).toBe(2);
  await s.open('Icons');
  await page.getByPlaceholder('Search icons…').fill('star');
  await page.waitForTimeout(800);
  await page.getByTitle(/star/i).first().click();
  await page.waitForTimeout(1500);
  expect(await s.layers()).toBe(3);
  await s.clean();
});

test('Images: a photo uploads onto the canvas', async ({ page }) => {
  const s = await studio(page);
  await s.uploadPhoto();
  expect(await s.layers()).toBe(1);
  await s.clean();
});

test('Images: smart crop keeps the format, not the old box', async ({ page }) => {
  const s = await studio(page);
  await s.uploadPhoto();
  await page.getByRole('button', { name: /Smart crop to platform/ }).click();
  await page.waitForTimeout(2500);
  // IG Feed, the default format, is 1080x1350.
  const w = await inspectorValue(page, 'W');
  const h = await inspectorValue(page, 'H');
  expect(w).toBeGreaterThan(0);
  expect(h / w).toBeCloseTo(1350 / 1080, 1);
  expect(await s.toasts()).not.toMatch(/fail/i);
  await s.clean();
});

test.describe('in its own organisation', () => {
  // Uploads count against the organisation's limit: on the shared test
  // organisation they pushed the Safari clip tests over it (429).
  let done: () => Promise<void> = async () => undefined;
  test.beforeEach(async ({ context }) => {
    const prisma = database();
    const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
    await context.clearCookies();
    await context.addCookies((await org.api.storageState()).cookies);
    done = async () => {
      await org.remove();
      await prisma.$disconnect();
    };
  });
  test.afterEach(async () => {
    await done();
  });

// After any filter the image tools said "Add an image to the canvas first"
// about the selected photo: a filter swaps its element for a canvas.
test('Images: smart crop and remove background still work after a filter', async ({ page }) => {
  const s = await studio(page);
  await s.uploadPhoto();
  await page.getByRole('button', { name: 'B&W', exact: true }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /Smart crop to platform/ }).click();
  await page.waitForTimeout(2500);
  expect(await s.toasts()).not.toContain('Add an image to the canvas first');
  const done = page.waitForResponse(
    (r) => r.url().includes('/media/remove-background') && r.request().method() === 'POST'
  );
  await page.getByRole('button', { name: /Remove background/ }).click();
  expect((await done).status()).toBe(201);
  expect(await s.toasts()).not.toContain('Add an image to the canvas first');
  await s.clean();
});
});

// Typed key by key, as a customer types: the field showed the clamped value
// after every key, so "1320" became 4320 (the "1" raised to the minimum 4).
test('Inspector: a width typed into W is the width the image gets', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await s.uploadPhoto();
  const w = page.getByRole('spinbutton', { name: 'W', exact: true });
  await w.click();
  await w.press('ControlOrMeta+a');
  await page.keyboard.type('1320', { delay: 50 });
  await page.keyboard.press('Enter');
  await expect.poll(() => inspectorValue(page, 'W')).toBe(1320);
  await s.clean();
});

test('Images: remove background puts a library cut-out on the canvas', async ({ page }) => {
  const s = await studio(page);
  await s.uploadPhoto();
  const done = page.waitForResponse(
    (r) => r.url().includes('/media/remove-background') && r.request().method() === 'POST'
  );
  await page.getByRole('button', { name: /Remove background/ }).click();
  expect((await done).status()).toBe(201);
  await expect(page.getByRole('button', { name: /Removing/ })).toHaveCount(0);
  expect(await s.toasts()).not.toMatch(/fail|unavailable/i);
  expect(await s.layers()).toBe(1);
  await s.clean();
});

// A template's photo sits behind its text. The cut-out (and a smart crop or a
// replaced image) used to land on top of every layer, covering the headline,
// and undo took two steps, the first leaving no photo at all.
test('Images: remove background keeps the photo behind the text, one undo brings it back', async ({
  page,
}) => {
  const s = await studio(page);
  await s.uploadPhoto();
  await s.tool('Text').click();
  await page.waitForTimeout(800);
  const order = async () => {
    await s.layers();
    return page
      .locator('div:has(> button[aria-label="Bring forward"]) > button:first-child')
      .evaluateAll((rows) => rows.map((r) => r.getAttribute('title')));
  };
  const before = await order();
  expect(before).toHaveLength(2);
  expect(before[1]).toBe('Image');

  await page.locator('button[title="Image"]').click();
  await s.open('Images');
  const done = page.waitForResponse(
    (r) => r.url().includes('/media/remove-background') && r.request().method() === 'POST'
  );
  await page.getByRole('button', { name: /Remove background/ }).click();
  expect((await done).status()).toBe(201);
  await expect(page.getByRole('button', { name: /Removing/ })).toHaveCount(0);
  await page.waitForTimeout(800);
  expect(await order()).toEqual(before);

  await page.getByTitle('Undo (Ctrl+Z)').click();
  await page.waitForTimeout(800);
  expect(await order()).toEqual(before);
  await s.clean();
});

test('Stock photos: search shows results', async ({ page }) => {
  const s = await studio(page);
  await s.open('Stock photos');
  await page.getByRole('button', { name: 'Unsplash', exact: true }).click();
  // The panel opens on a starter search; a click and typing replace it.
  const box = page.getByPlaceholder('e.g. coffee, office, summer');
  await expect(box).toHaveValue('business');
  await box.click();
  const query = `studio tools ${Date.now()}`;
  await page.keyboard.type(query);
  await expect(box).toHaveValue(query);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: 'Unsplash', exact: true }).first()).toBeVisible();
  await expect(page.getByText('Photo by')).toBeVisible();
  // The credit has to show "on Unsplash" with its link, not cut it off at the
  // column edge: toBeVisible() above passes for a link clipped by overflow.
  const credit = page.locator('span', { hasText: /^Photo by .* on Unsplash$/ }).first();
  const link = credit.getByRole('link', { name: 'Unsplash', exact: true });
  const [creditBox, linkBox] = [await credit.boundingBox(), await link.boundingBox()];
  expect(linkBox!.x + linkBox!.width).toBeLessThanOrEqual(creditBox!.x + creditBox!.width + 1);
  await s.clean();
});

test('Templates: a built-in template fills the canvas', async ({ page }) => {
  const s = await studio(page);
  await s.open('Templates');
  await page.getByText('Modern Promo').first().click();
  await page.waitForTimeout(2500);
  expect(await s.layers()).toBeGreaterThan(2);
  expect(await s.toasts()).not.toMatch(/Failed to apply template/);
  await s.clean();
});

// Typing a word ran the search about three times a second for as long as the
// word stayed, each request aborted by the next; nothing ever came back.
// One word, one search, and its results.
test('Templates: a search runs once and shows what it found', async ({ page }) => {
  const s = await studio(page);
  let searches = 0;
  await page.route('**/api/media/search-templates', (route) => {
    searches++;
    return route.fulfill({ json: [{ id: 'promo-modern', score: 0.9 }] });
  });
  await s.open('Templates');
  await page.getByPlaceholder(/Search templates/).fill('sale');
  await expect(page.getByText('Modern Promo').first()).toBeVisible();
  await page.waitForTimeout(4_000);
  expect(searches).toBe(1);
  await s.clean();
});

test('Brand Kit opens and loads', async ({ page }) => {
  const s = await studio(page);
  await s.open('Brand Kit');
  await expect(page.getByText('Loading brand kit…')).toHaveCount(0);
  await s.clean();
});

test('Layers: hide and show a layer', async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await page.waitForTimeout(800);
  await s.layers();
  await page.getByRole('button', { name: 'Hide', exact: true }).first().click();
  await page.getByRole('button', { name: 'Show', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Hide', exact: true })).toHaveCount(1);
  await s.clean();
});

test('Carousel: add and duplicate slides', async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await page.getByRole('button', { name: /Carousel mode/ }).click();
  await page.getByRole('button', { name: '+ Slide', exact: true }).click();
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(page.getByText(/Slide \d of 3/)).toBeVisible();
  await s.clean();
});

test('Download PNG and Save as template', async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await page.getByRole('button', { name: 'Export' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Download PNG/ }).click();
  expect((await download).suggestedFilename()).toMatch(/\.png$/);

  await page.getByRole('button', { name: 'Export' }).click();
  const saved = page.waitForResponse(
    (r) => r.url().includes('/media/upload-simple') && r.request().method() === 'POST'
  );
  await page.getByRole('menuitem', { name: /Save as template/ }).click();
  expect((await saved).status()).toBe(201);
  await expect(page.getByText('Your templates', { exact: false })).toBeVisible();
  await s.clean();
});

// The layer list from the keyboard alone: pick a layer, delete it.
test('Layers: a layer is picked and deleted from the keyboard', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await page.getByRole('button', { name: /Add text/ }).click();
  expect(await s.layers()).toBe(2);
  const row = page.locator('div.group > button[aria-pressed]').last();
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: /^(Hide|Show)$/ })).toHaveCount(1);
  await s.clean();
});

// Pinterest's recommended pin is 2:3; the PNG has to come out at that size.
test('Pinterest Pin (2:3) downloads as a 1000x1500 PNG', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await page.getByRole('button', { name: 'Pinterest Pin (2:3)', exact: true }).click();
  await expect(page.getByText('1000×1500px')).toBeVisible();
  await page.getByRole('button', { name: 'Export' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Download PNG/ }).click();
  const stream = await (await download).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const png = Buffer.concat(chunks);
  // A PNG says its size in the IHDR chunk, bytes 16-23.
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1000, 1500]);
  await s.clean();
});

// Saved while the Templates panel was already open, the new template did not
// show under "Your templates" until the panel was closed and opened again.
test('Save as template with the Templates panel open lists it at once', async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  const listed = () =>
    page.waitForResponse((r) => r.url().includes('/media/my-templates') && r.status() === 200);
  const first = listed();
  await s.open('Templates');
  await first;
  // Other tests save templates too: compare with what the server says, not
  // with a count taken before.
  const again = listed();
  const marked = page.waitForResponse(
    (r) => /\/media\/[^/]+\/template$/.test(r.url()) && r.request().method() === 'PUT'
  );
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: /Save as template/ }).click();
  const put = await marked;
  expect(put.status()).toBe(200);
  const id = put.url().split('/').at(-2);
  const list: { id: string }[] = await (await again).json();
  expect(list.map((m) => m.id)).toContain(id);
  await expect(page.locator('button[title^="Apply this template"]')).toHaveCount(list.length);
  await s.clean();
});

// Replace image recorded the swap twice: the first Ctrl+Z changed nothing and
// the old photo came back only on the second.
test('Images: one undo brings back the photo a Replace swapped out', async ({ page }) => {
  const s = await studio(page);
  await s.uploadPhoto();
  // The canvas's average red channel: the photo is blue and yellow, the
  // replacement red. Read after two frames: a canvas resized for the new
  // photo is blank until its next render (WebKit, measured: 0 between two
  // reads), and a blank read would also pass for the photo coming back.
  const red = () =>
    page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const c = document.querySelector('canvas.lower-canvas') as HTMLCanvasElement;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i];
      return sum / (d.length / 4);
    });
  const before = await red();
  const replaced = page.waitForResponse(
    (r) => r.url().includes('/media/upload-simple') && r.request().method() === 'POST'
  );
  await page
    .locator('input[type="file"]')
    .nth(1)
    .setInputFiles({
      name: 'replacement.png',
      mimeType: 'image/png',
      buffer: await sharp({
        create: { width: 400, height: 600, channels: 3, background: { r: 230, g: 20, b: 20 } },
      })
        .png()
        .toBuffer(),
    });
  expect((await replaced).status()).toBe(201);
  await expect.poll(red, { timeout: 10_000 }).toBeGreaterThan(before + 20);
  await page.getByTitle('Undo (Ctrl+Z)').click();
  // The photo comes back (re-rendered from history, so within a shade).
  await expect.poll(async () => Math.abs((await red()) - before), { timeout: 5_000 }).toBeLessThan(3);
  await s.clean();
});

// Slide thumbnails were clickable divs: the keyboard could not reach them.
test('Carousel: a slide thumbnail is a button the keyboard reaches', async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await page.getByRole('button', { name: /Carousel mode/ }).click();
  await page.getByRole('button', { name: '+ Slide', exact: true }).click();
  await expect(page.getByText(/Slide 2 of 2/)).toBeVisible();
  const first = page.getByRole('button', { name: 'Go to Slide 1', exact: true });
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Slide 1 of 2/)).toBeVisible();
  await expect(first).toHaveAttribute('aria-current', 'true');
  await s.clean();
});

// Undo is one step per action, from wherever the action was made.
const addText = async (page: Page, s: Awaited<ReturnType<typeof studio>>) => {
  await s.tool('Text').click();
  await page.waitForTimeout(800);
  expect(await s.layers()).toBe(1);
  await selectFirstLayer(page);
};
const selectFirstLayer = async (page: Page) => {
  await page.locator('div:has(> button[aria-label="Bring forward"]) > button:first-child').first().click();
  await expect(page.getByRole('slider', { name: 'Letter spacing' })).toBeVisible();
};
const undoKey = (page: Page) => page.keyboard.press('ControlOrMeta+z');

// Clicking a slider leaves the focus on it, and Ctrl+Z was ignored while any
// <input> had the focus: the change could only be undone after clicking away.
test('Undo: Ctrl+Z straight after a slider undoes the slider', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await addText(page, s);
  const spacing = page.getByRole('slider', { name: 'Letter spacing' });
  const before = await spacing.inputValue();
  await spacing.focus();
  await page.keyboard.press('ArrowRight');
  await expect(spacing).not.toHaveValue(before);
  await undoKey(page);
  await selectFirstLayer(page);
  await expect(spacing).toHaveValue(before);
  await s.clean();
});

// A field the user only passed through committed the unchanged design, and
// each of those empty entries took one Ctrl+Z that visibly did nothing.
test('Undo: passing through the inspector adds no undo step', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await addText(page, s);
  for (const name of ['Letter spacing', 'Line spacing', 'Opacity', 'Rotation']) {
    await page.getByRole('slider', { name }).first().focus();
    await page.keyboard.press('Tab');
  }
  await page.getByTitle('Undo (Ctrl+Z)').click();
  await expect.poll(() => s.layers()).toBe(0);
  await s.clean();
});

// Holding an arrow key repeats it many times a second; every repeat was its
// own undo step, which pushed the earlier work out of the 30-step history.
test('Undo: holding an arrow key moves the object as one step', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await addText(page, s);
  const x = await inspectorValue(page, 'X' as 'W');
  await page.getByTitle('Undo (Ctrl+Z)').focus();
  for (let i = 0; i < 12; i += 1) await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await expect.poll(() => inspectorValue(page, 'X' as 'W')).toBeGreaterThan(x);
  await page.getByTitle('Undo (Ctrl+Z)').click();
  await expect.poll(() => s.layers()).toBe(1);
  await selectFirstLayer(page);
  await expect.poll(() => inspectorValue(page, 'X' as 'W')).toBe(x);
  await s.clean();
});

// Copying a multiple selection copied the selection box itself: the paste
// arrived as one object that could not be taken apart.
test('Select: copy and paste, and duplicate, of several objects give each its own layer', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await s.open('Shapes');
  await page.getByRole('button', { name: /Rectangle/i }).first().click();
  expect(await s.layers()).toBe(2);
  await page.getByTitle('Undo (Ctrl+Z)').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => s.layers()).toBe(4);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+d');
  await expect.poll(() => s.layers()).toBe(8);
  await page.getByTitle('Undo (Ctrl+Z)').click();
  await expect.poll(() => s.layers()).toBe(4);

  // Deleting several objects was one undo step per object.
  await page.getByTitle('Undo (Ctrl+Z)').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await expect.poll(() => s.layers()).toBe(0);
  await page.getByTitle('Undo (Ctrl+Z)').click();
  await expect.poll(() => s.layers()).toBe(4);
  await s.clean();
});

// The font of a selected text could only be changed from the Text tool, whose
// rail button adds a new text, and the change was no undo step: the Ctrl+Z
// meant for the font undid the step before it as well.
test('Font of the selected text: changed from the inspector, one Ctrl+Z brings it back', { tag: '@safari' }, async ({
  page,
}) => {
  const s = await studio(page);
  await addText(page, s);
  const font = page.getByRole('combobox', { name: 'Font', exact: true });
  await expect(font).toHaveValue(/Geist/);
  await font.selectOption({ label: 'Montserrat' });
  await expect(font).toHaveValue(/Montserrat/);
  expect(await s.layers()).toBe(1);
  await undoKey(page);
  await expect.poll(() => s.layers()).toBe(1);
  await selectFirstLayer(page);
  await expect(font).toHaveValue(/Geist/);
  await s.clean();
});

// The credit is spent on the server whatever the browser does. Opening
// another panel while the design was being made aborted the request and the
// paid-for design never reached the canvas.
test('AI Generate: the design lands on the canvas after a switch to another panel', { tag: '@safari' }, async ({
  page,
}) => {
  test.setTimeout(90_000);
  const s = await studio(page);
  await page.route('**/api/media/generate-post-design', async (route) => {
    const response = await route.fetch();
    await new Promise((r) => setTimeout(r, 2_500));
    await route.fulfill({ response });
  });
  await s.open('AI Generate');
  await page.getByPlaceholder('e.g. Summer sale -50% at a clothing store').fill('Autumn coffee offer at a small cafe');
  const done = page.waitForResponse((r) => r.url().includes('/media/generate-post-design'));
  await page.getByRole('button', { name: 'Generate Design', exact: true }).click();
  await s.open('Layers');
  expect((await done).status()).toBe(201);
  await expect.poll(() => s.layers(), { timeout: 20_000 }).toBeGreaterThan(1);
  await s.clean();
});

test('AI Generate: a carousel of three makes three slides', { tag: '@safari' }, async ({ page }) => {
  test.setTimeout(90_000);
  const s = await studio(page);
  await s.open('AI Generate');
  await page.getByPlaceholder('e.g. Summer sale -50% at a clothing store').fill('Three tips for a calmer morning');
  await page.locator('select:has(option[value="5"])').selectOption('3');
  const done = page.waitForResponse((r) => r.url().includes('/media/generate-carousel-design'));
  await page.getByRole('button', { name: 'Generate carousel (3)', exact: true }).click();
  expect((await done).status()).toBe(201);
  await expect(page.getByRole('button', { name: /^Go to Slide \d+$/ })).toHaveCount(3, { timeout: 20_000 });
  await s.clean();
});

// From a link: the article is the brief, so the prompt may stay empty, and
// what the server says about an unreadable page is what the user reads.
test('AI Generate: a link alone is sent as the brief, and an unreadable page says why', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  const message =
    'We could not read an article at that address. Check the link opens without signing in, or paste the text into the prompt instead.';
  let sent: Record<string, unknown> | null = null;
  await page.route('**/api/media/generate-carousel-design/stream', (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ statusCode: 422, message }),
    });
  });
  await s.open('AI Generate');
  const link = page.getByPlaceholder('https://your-site.com/blog/article');
  await page.locator('select:has(option[value="5"])').selectOption('3');
  const go = page.getByRole('button', { name: 'Generate carousel (3)', exact: true });

  await link.fill('your-site.com/blog');
  await go.click();
  await expect(page.getByText('Enter a full link that starts with https://')).toBeVisible();
  expect(sent).toBeNull();

  await link.fill('https://blog.example/launch-week');
  await go.click();
  await expect(page.getByText(message)).toHaveCount(1);
  expect(sent).toMatchObject({ sourceUrl: 'https://blog.example/launch-week', slidesCount: 3 });
  expect(sent).not.toHaveProperty('prompt');
  await expect(go).toBeEnabled();
  // No s.clean(): the 422 this test answers with is the one failed request.
});

// Out of credits: say so once, with the way to more, and leave the button
// usable.
test('AI Generate: out of credits is said once, with the way to Billing', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await page.route('**/api/media/generate-post-design', (route) =>
    route.fulfill({
      status: 402,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 402,
        message: 'No image generation credits remaining for this billing cycle',
      }),
    })
  );
  await s.open('AI Generate');
  await page.getByPlaceholder('e.g. Summer sale -50% at a clothing store').fill('Spring sale');
  await page.getByRole('button', { name: 'Generate Design', exact: true }).click();
  await expect(page.getByText('No image generation credits remaining for this billing cycle')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Go to billing' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Generate Design', exact: true })).toBeEnabled();
});

// A Refine that added or removed layers recorded each of them, plus an
// unstamped copy of the result: the first Ctrl+Z after it visibly did nothing.
test('AI Refine: one Ctrl+Z undoes the whole refinement', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await s.tool('Text').click();
  await s.open('Shapes');
  await page.getByRole('button', { name: /Rectangle/i }).first().click();
  expect(await s.layers()).toBe(2);
  await page.route('**/api/media/refine-design', async (route) => {
    const { spec } = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        patch: { ops: spec.layers.map((l: { id: string }) => ({ op: 'delete', id: l.id })) },
        explanation: 'Cleared the design.',
      }),
    });
  });
  await s.open('AI Refine');
  await page.getByPlaceholder(/shorten the headline/).fill('Remove everything');
  await page.getByRole('button', { name: 'Refine design', exact: true }).click();
  await expect(page.getByText('Cleared the design.')).toBeVisible();
  expect(await s.layers()).toBe(0);
  await page.getByTitle('Undo (Ctrl+Z)').click();
  await expect.poll(() => s.layers()).toBe(2);
  await s.clean();
});

// A camera photo (tens of MB) was uploaded as it was and refused by the
// upload limit; the image was then pointed at "undefined". Studio brings it
// down to 2048 px first, like the composer does.
test('Images: a 20+ MB camera photo goes onto the canvas at 2048 px', { tag: '@safari' }, async ({ page }) => {
  test.setTimeout(120_000);
  const s = await studio(page);
  const w = 6000;
  const h = 4000;
  const noise = Buffer.alloc(w * h * 3);
  for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 2654435761) >>> 24;
  const big = await sharp(noise, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  expect(big.length).toBeGreaterThan(10 * 1024 * 1024);
  await s.open('Images');
  const uploaded = page.waitForResponse(
    (r) => r.url().includes('/media/upload-simple') && r.request().method() === 'POST'
  );
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'DSC_0001.JPG', mimeType: 'image/jpeg', buffer: big });
  const res = await uploaded;
  expect(res.status()).toBe(201);
  const stored = await sharp(await (await page.request.get((await res.json()).path)).body()).metadata();
  expect([stored.width, stored.height]).toEqual([2048, 1365]);
  await expect.poll(() => s.layers(), { timeout: 15_000 }).toBe(1);
  await s.clean();
});

// A large WebP logo with transparency came out as JPEG, on a black square.
test('Images: a large transparent WebP keeps its transparency', { tag: '@safari' }, async ({ page }) => {
  test.setTimeout(90_000);
  const s = await studio(page);
  const logo = await sharp({
    create: { width: 3000, height: 3000, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: Buffer.from('<svg width="3000" height="3000"><circle cx="1500" cy="1500" r="900" fill="#e11d48"/></svg>') }])
    .webp()
    .toBuffer();
  await s.open('Images');
  const uploaded = page.waitForResponse(
    (r) => r.url().includes('/media/upload-simple') && r.request().method() === 'POST'
  );
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'logo.webp', mimeType: 'image/webp', buffer: logo });
  const res = await uploaded;
  expect(res.status()).toBe(201);
  const stored = await sharp(await (await page.request.get((await res.json()).path)).body()).metadata();
  expect(stored.hasAlpha).toBe(true);
  expect(stored.width).toBe(2048);
  await s.clean();
});

// Held arrow, then the window loses focus: the key comes up elsewhere and no
// keyup arrives. The move was never recorded, and the next Ctrl+Z took the
// step before it.
test('Undo: a nudge is recorded when the window loses focus mid-press', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await addText(page, s);
  const x = await inspectorValue(page, 'X' as 'W');
  await page.getByTitle('Undo (Ctrl+Z)').focus();
  for (let i = 0; i < 5; i += 1) await page.keyboard.down('ArrowRight');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.getByTitle('Undo (Ctrl+Z)').click();
  await expect.poll(() => s.layers()).toBe(1);
  await selectFirstLayer(page);
  await expect.poll(() => inspectorValue(page, 'X' as 'W')).toBe(x);
  await page.keyboard.up('ArrowRight');
  await s.clean();
});

// Copy finishes asynchronously (an image is cloned by loading it again), and
// a paste straight after the copy found the clipboard still empty or holding
// the previous copy.
test('Select: a paste straight after the copy pastes what was just copied', { tag: '@safari' }, async ({ page }) => {
  const s = await studio(page);
  await s.uploadPhoto();
  await s.tool('Text').click();
  expect(await s.layers()).toBe(2);
  await page.getByTitle('Undo (Ctrl+Z)').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => s.layers()).toBe(4);
  await s.clean();
});

test('AI Generate: Upcoming occasions has the whole UK year, two on one day included', async ({ page }) => {
  // The page's clock only: the day before Halloween 2027.
  await page.clock.setFixedTime(new Date('2027-10-30T12:00:00Z'));
  await page.route('https://date.nager.at/**', (route) => route.fulfill({ json: [] }));
  await page.goto('/studio');
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /Blank canvas/ }).click();
  const tool = page.getByRole('button', { name: 'AI Generate', exact: true }).first();
  if ((await tool.getAttribute('aria-pressed')) !== 'true') await tool.click();

  const chips = page.getByRole('button', { name: /^In \d+ days?:/ });
  await expect(chips).toHaveText([
    'In 1 day: Halloween',
    'In 1 day: Clocks go back',
    'In 6 days: Bonfire Night',
    'In 12 days: Armistice Day',
  ]);
  await page.getByRole('button', { name: '+ Show more' }).click();
  await expect(chips).toHaveCount(12);
  await expect(chips.filter({ hasText: 'Black Friday' })).toHaveCount(1);
  await expect(chips.filter({ hasText: 'Hanukkah' })).toHaveCount(1);
});
