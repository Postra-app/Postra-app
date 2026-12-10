import { expect, test } from '@playwright/test';
import { database } from '../helpers';
import { USERS } from '../seed';

// Getting around the web app on a phone (390 px): the menu, the bar at the
// bottom, and what a finger can do with a post in the list. The width tests
// measure that pages fit; these check that the controls work.
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('the menu lists every page, holds the page still behind it and closes on a choice', async ({ page }) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Open menu' }).tap();
  const menu = page.getByRole('complementary', { name: 'Main menu' });
  await expect(menu).toBeVisible();
  expect(await menu.getByRole('link').allInnerTexts()).toEqual([
    'Calendar', 'Agent', 'Analytics', 'Studio', 'Auto Post', 'Media', 'Plugs', 'Help', 'Billing', 'Settings',
  ]);
  const box = (await menu.boundingBox())!;
  expect(box.x).toBe(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');

  await menu.getByRole('link', { name: 'Analytics' }).tap();
  await expect(page).toHaveURL(/\/analytics/);
  await expect(menu).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
});

test('the bottom bar and the bell are on screen and the bar goes where it says', async ({ page }) => {
  await page.goto('/launches');
  const bar = page.getByRole('navigation', { name: 'Mobile navigation' });
  await expect(bar).toBeVisible();
  expect(await bar.getByRole('link').allInnerTexts()).toEqual(['Calendar', 'Agent', 'Media', 'Settings']);
  const box = (await bar.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  await expect(page.getByRole('button', { name: 'Notifications' })).toBeVisible();

  await bar.getByRole('link', { name: 'Media' }).tap();
  await expect(page).toHaveURL(/\/media/);
  await expect(bar).toBeVisible();
});

// The calendar opened on the saved view and switched to the list a moment
// later, rewriting the address; a tap made in that moment was dropped. The
// tests above tap as soon as the page has loaded, which is that moment.
test('a phone opens the calendar on the list without changing the address', async ({ page }) => {
  await page.goto('/launches');
  await expect(page.getByRole('button', { name: 'Scheduled', exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(new URL(page.url()).search).toBe('');
});

// The actions of a post showed on hover only, and a phone has no hover:
// Preview, Duplicate and Delete could not be reached from the list.
test('a post in the list shows Preview, Duplicate and Delete without hover', async ({ page }) => {
  const prisma = database();
  const channel = await prisma.integration.findUniqueOrThrow({ where: { id: USERS.a.channel.id } });
  const text = `Phone actions ${Date.now()}`;
  const post = await prisma.post.create({
    data: {
      organizationId: channel.organizationId,
      integrationId: channel.id,
      group: `phone-actions-${Date.now()}`,
      content: `<p>${text}</p>`,
      publishDate: new Date(Date.now() + 3_600_000),
    },
  });
  try {
    await page.goto('/launches');
    await expect(page.getByText(text).first()).toBeVisible();
    const tile = page.locator('[class*="group"]').filter({ hasText: text }).last();
    for (const name of ['Preview Post', 'Duplicate Post', 'Delete Post']) {
      const action = tile.getByRole('button', { name, exact: true });
      await expect(action, name).toBeVisible();
      const box = (await action.boundingBox())!;
      expect(box.x + box.width, name).toBeLessThanOrEqual(390);
    }
    // The bar is the colour of the channel or of the tag. Delete was a red
    // icon straight on it, invisible on a red bar (YouTube, Pinterest), so it
    // carries a background of its own.
    const chip = tile.getByRole('button', { name: 'Delete Post', exact: true }).locator('span').first();
    const colours = await chip.evaluate((element) => {
      const style = getComputedStyle(element);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const rgba = (colour: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
        return Array.from(context.getImageData(0, 0, 1, 1).data);
      };
      return { icon: rgba(style.color), behind: rgba(style.backgroundColor) };
    });
    expect(colours.behind[3], 'the Delete icon has an opaque background of its own').toBe(255);
    const luminance = ([r, g, b]: number[]) => {
      const [x, y, z] = [r, g, b].map((value) => {
        const channel = value / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * x + 0.7152 * y + 0.0722 * z;
    };
    const [light, dark] = [luminance(colours.icon), luminance(colours.behind)].sort((a, b) => b - a);
    expect((light + 0.05) / (dark + 0.05), 'contrast of the Delete icon').toBeGreaterThanOrEqual(3);
  } finally {
    await prisma.post.delete({ where: { id: post.id } }).catch(() => undefined);
    await prisma.$disconnect();
  }
});

// A channel with settings of its own (a Discord channel to post to): on a
// phone they open under the editor.
test('the composer on a phone opens the settings of the channel', async ({ page }) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post', exact: true }).first().tap();
  await page.getByRole('img', { name: 'discord', exact: true }).first().tap();
  const settings = page.getByText('Settings', { exact: true }).last();
  await expect(settings).toBeVisible();
  const box = (await settings.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});
