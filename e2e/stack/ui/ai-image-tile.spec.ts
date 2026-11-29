import { expect, test } from '@playwright/test';
import { openComposer } from './ui-helpers';

// An AI image in a post was a 40 px square with four unnamed round buttons:
// nobody could tell what had been generated, what the buttons did, or that
// the picture was in the media library. Now it says so, the tile is larger,
// hovering shows the picture large, and every corner button names itself.
test('an AI image says it is saved, shows large on hover, and its buttons say what they do', async ({ page }) => {
  test.setTimeout(90_000);
  await openComposer(page, 'bluesky', 'A post with an AI picture');
  const editor = page.getByRole('dialog', { name: 'Post editor' });

  await editor.getByRole('button', { name: 'AI Image', exact: true }).click();
  await page.getByPlaceholder('Describe the image you want to generate').fill('A paper boat');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('status').getByText('Image saved to Media and added to your post')).toBeVisible({ timeout: 30_000 });

  const tile = editor.locator('.sortable-container > div').first();
  await expect(tile).toBeVisible();
  expect((await tile.boundingBox())!.width).toBeGreaterThanOrEqual(60);

  // drawn over the page, not inside the tile
  const large = page.locator('[data-preview="large"]');
  await expect(large).toBeHidden();
  await tile.hover();
  await expect(large).toBeVisible();

  for (const name of ['Remove from post', 'Retouch photo - open in Studio', 'Edit design - open in Studio', 'Alt text']) {
    const button = tile.getByRole('button', { name, exact: true });
    await button.hover();
    await expect(button.getByText(name, { exact: true })).toBeVisible();
  }
});

// The large preview opened above the tile inside the editor's scroll area,
// so with the editor scrolled the top of the picture was cut off.
// It is drawn over the page now, above the tile or below it when there is no
// room above, and nothing clips it.
test('the large preview of a tile is never cut off by the scrolled editor', async ({ page }) => {
  test.setTimeout(90_000);
  // A laptop-height window and a long post: the editor scrolls.
  await page.setViewportSize({ width: 1280, height: 640 });
  await openComposer(page, 'bluesky', 'A post with an AI picture');
  for (let i = 0; i < 25; i++) await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: 'Post editor' });

  await editor.getByRole('button', { name: 'AI Image', exact: true }).click();
  await page.getByPlaceholder('Describe the image you want to generate').fill('A paper boat');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('status').getByText('Image saved to Media and added to your post')).toBeVisible({ timeout: 30_000 });

  const tile = editor.locator('.sortable-container > div').first();
  // Scroll every scrolling ancestor so the tile sits at the very top of it:
  // no room above inside the editor.
  const scrolled = await tile.evaluate((el) => {
    let n = 0;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY;
      if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) {
        p.scrollTop += el.getBoundingClientRect().top - p.getBoundingClientRect().top;
        n++;
      }
    }
    return n;
  });
  expect(scrolled, 'the editor does not scroll, so the test proves nothing').toBeGreaterThan(0);
  await tile.hover();
  const large = page.locator('[data-preview="large"]');
  await expect(large).toBeVisible();

  const clip = await large.evaluate((el) => {
    const r = el.getBoundingClientRect();
    let top = 0, left = 0, bottom = window.innerHeight, right = window.innerWidth;
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const s = getComputedStyle(p);
      if ([s.overflow, s.overflowX, s.overflowY].some((o) => o !== 'visible')) {
        const b = p.getBoundingClientRect();
        top = Math.max(top, b.top); left = Math.max(left, b.left);
        bottom = Math.min(bottom, b.bottom); right = Math.min(right, b.right);
      }
    }
    return { cut: r.top < top - 0.5 || r.left < left - 0.5 || r.bottom > bottom + 0.5 || r.right > right + 0.5, r: [r.top, r.bottom], box: [top, bottom] };
  });
  expect(clip, JSON.stringify(clip)).toMatchObject({ cut: false });
  await page.screenshot({ path: 'e2e/stack/.results/tile-preview-scrolled.png' });
});

// Focus that leaves the tile closes the large picture for good: a later
// scroll of the editor must not bring it back.
test('the large preview stays closed after focus leaves the tile and the editor scrolls', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 640 });
  await openComposer(page, 'bluesky', 'A post with an AI picture');
  for (let i = 0; i < 25; i++) await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: 'Post editor' });

  await editor.getByRole('button', { name: 'AI Image', exact: true }).click();
  await page.getByPlaceholder('Describe the image you want to generate').fill('A paper boat');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('status').getByText('Image saved to Media and added to your post')).toBeVisible({ timeout: 30_000 });

  await page.mouse.move(1, 1);
  const tile = editor.locator('.sortable-container > div').first();
  const large = page.locator('[data-preview="large"]');
  await tile.getByRole('button', { name: 'Remove from post', exact: true }).focus();
  await expect(large).toBeVisible();
  await editor.locator('[contenteditable="true"]').first().focus();
  await expect(large).toBeHidden();

  await tile.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY;
      if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) p.scrollTop += 30;
    }
  });
  await page.waitForTimeout(300);
  await expect(large).toBeHidden();
});
