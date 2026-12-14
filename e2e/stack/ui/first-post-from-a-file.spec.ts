import { expect, Page, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';
import { watchForErrors } from './ui-helpers';

// Someone makes a video first and looks for the next step after that. Three
// places did not show it: the library (a finished file could be looked at or
// deleted, nothing else), the composer without a channel ("Select a channel
// first" was a dead button) and the preview (blank while the post had a file
// and no words).
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });

let prisma: ReturnType<typeof database>;
let org: Awaited<ReturnType<typeof throwawayOrg>>;
test.beforeAll(async () => {
  prisma = database();
  org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 10, channels: 2 });
  for (const [name, type] of [['holiday.mp4', 'video'], ['beach.png', 'image']]) {
    await prisma.media.create({
      data: { organizationId: org.orgId, name, originalName: name, path: `http://localhost:54000/${type === 'image' ? 'no-picture.jpg' : name}`, type },
    });
  }
});
test.beforeEach(async ({ context }) => {
  await context.addCookies((await org.api.storageState()).cookies);
});
test.afterAll(async () => {
  await org.remove();
  await prisma.$disconnect();
});

const editorOf = (page: Page) => page.getByRole('dialog', { name: 'Post editor' });
const attached = (page: Page) => editorOf(page).locator('.sortable-container').first();

test('a file in the library starts a post, and the same file starts a second one', async ({ page }) => {
  await page.goto('/media');
  for (let i = 0; i < 2; i++) {
    const tile = page.locator('.group').filter({ hasText: 'holiday.mp4' }).last();
    await tile.hover();
    await tile.getByRole('button', { name: 'Create Post' }).click();
    await expect(editorOf(page)).toBeVisible();
    await expect(attached(page).getByRole('button', { name: 'Remove from post' })).toBeAttached();
    await editorOf(page).getByRole('button', { name: 'Close' }).filter({ visible: true }).click();
    await expect(editorOf(page)).toHaveCount(0);
    await page.getByRole('link', { name: 'Media', exact: true }).first().click();
    await expect(page).toHaveURL(/\/media/);
  }
});

test('the large preview in the library starts a post too', async ({ page }) => {
  await page.goto('/media');
  const tile = page.locator('.group').filter({ hasText: 'beach.png' }).last();
  await tile.hover();
  await tile.getByRole('button', { name: 'Preview' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create Post' }).click();
  await expect(editorOf(page)).toBeVisible();
  await expect(attached(page).getByRole('button', { name: 'Remove from post' })).toBeAttached();
});

test('the keyboard starts a post from a tile', async ({ page }) => {
  await page.goto('/media');
  await expect(page.locator('.group').filter({ hasText: 'holiday.mp4' }).last()).toBeVisible();
  await page.getByPlaceholder('Search by file name').focus();
  const create = page.locator('.group').getByRole('button', { name: 'Create Post' }).first();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    if (await create.evaluate((button) => button === document.activeElement)) break;
  }
  await expect(create).toBeFocused();
  await expect(create).toHaveCSS('opacity', '1');

  await page.keyboard.press('Enter');
  await expect(editorOf(page)).toBeVisible();
  await expect(attached(page).getByRole('button', { name: 'Remove from post' })).toBeAttached();
});

test('without a channel the button leads to the channels, and the keyboard picks one', async ({ page }) => {
  const problems = watchForErrors(page);
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post' }).first().click();
  const editor = editorOf(page);
  await editor.getByRole('textbox').first().click();
  await page.keyboard.type('Where does this go?');

  await editor.getByRole('button', { name: 'Select a channel first' }).click();
  const channels = editor.getByRole('checkbox', { name: /Throwaway bluesky/ });
  await expect(channels).toHaveCount(2);
  await expect(channels.first()).toBeFocused();
  await expect(channels.first()).toHaveAttribute('aria-checked', 'false');

  await page.keyboard.press('Space');
  await expect(channels.first()).toHaveAttribute('aria-checked', 'true');
  await expect(editor.getByRole('button', { name: 'Add to Calendar' })).toBeEnabled();
  expect(await prisma.post.count({ where: { organizationId: org.orgId } })).toBe(0);
  expect(problems).toEqual([]);
});

test('picking a channel leaves the others where they are', async ({ page }) => {
  // A width where the hint beside the channels pushed them onto a second row.
  await page.setViewportSize({ width: 1100, height: 900 });
  const more = [];
  for (let i = 0; i < 9; i++) {
    const { id, ...channel } = await prisma.integration.findFirstOrThrow({ where: { organizationId: org.orgId } });
    more.push((await prisma.integration.create({ data: { ...channel, internalId: `${channel.internalId}-${i}` } as any })).id);
  }
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post' }).first().click();
  const picks = editorOf(page).locator('[data-channel-pick]');
  await expect(picks).toHaveCount(11);
  const places = () => picks.evaluateAll((all) => all.map((el) => { const { x, y } = el.getBoundingClientRect(); return [Math.round(x), Math.round(y)]; }));
  const before = await places();
  await picks.first().click();
  await expect(picks.first()).toHaveAttribute('aria-checked', 'true');
  expect(await places()).toEqual(before);
  await prisma.integration.deleteMany({ where: { id: { in: more } } });
});

test('a saved draft says that it will not go out by itself', async ({ page }) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post' }).first().click();
  const editor = editorOf(page);
  await editor.getByRole('checkbox', { name: /Throwaway bluesky/ }).first().click();
  await editor.getByRole('textbox').first().click();
  await page.keyboard.type('A draft for later');
  await editor.getByRole('button', { name: 'Save as draft' }).click();

  await expect(
    page.getByText('Saved as a draft. It will not be published until you schedule it.')
  ).toBeVisible();
  const saved = await prisma.post.findMany({ where: { organizationId: org.orgId } });
  expect(saved.map((post) => post.state)).toEqual(['DRAFT']);
  await prisma.post.deleteMany({ where: { organizationId: org.orgId } });
});

test('a post with a picture and no words has a preview', async ({ page }) => {
  await page.goto('/media');
  const tile = page.locator('.group').filter({ hasText: 'beach.png' }).last();
  await tile.hover();
  await tile.getByRole('button', { name: 'Create Post' }).click();
  const editor = editorOf(page);
  await expect(attached(page).getByRole('button', { name: 'Remove from post' })).toBeAttached();
  await expect(editor.getByText('Start writing your post for a preview')).toHaveCount(0);
  await expect(editor.locator('a[href*="no-picture.jpg"] img')).toBeVisible();
});
