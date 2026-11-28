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

  const large = tile.locator(':scope > [aria-hidden="true"] img');
  await expect(large).toBeHidden();
  await tile.hover();
  await expect(large).toBeVisible();

  for (const name of ['Remove from post', 'Retouch photo - open in Studio', 'Edit design - open in Studio', 'Alt text']) {
    const button = tile.getByRole('button', { name, exact: true });
    await button.hover();
    await expect(button.getByText(name, { exact: true })).toBeVisible();
  }
});
