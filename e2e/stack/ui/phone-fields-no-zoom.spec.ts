import { expect, Page, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Safari on an iPhone zooms in on a field under 16px when it takes the focus
// and stays zoomed, so after signing in the page ran off the right edge
// (a trial on an iPhone, 2026-12-06). On a phone every text field is 16px.
test.use({ storageState: { cookies: [], origins: [] } });

const phone = { width: 390, height: 844 };

const smallFields = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('input, textarea, select')]
      .filter((e) => {
        const type = (e as HTMLInputElement).type;
        const box = e.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && !['checkbox', 'radio', 'range', 'color', 'file', 'hidden', 'button', 'submit', 'reset', 'image'].includes(type);
      })
      .filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16)
      .map((e) => `${e.tagName} ${(e as HTMLInputElement).name || (e as HTMLInputElement).type} ${getComputedStyle(e).fontSize}`)
  );

test('on a phone the sign-in and sign-up fields are 16px', async ({ page }) => {
  await page.setViewportSize(phone);
  for (const path of ['/auth/login', '/auth']) {
    await page.goto(path);
    await expect(page.locator('input[name="email"]')).toBeVisible();
    expect(await smallFields(page), path).toEqual([]);
  }
});

test('on a phone the fields inside the app are 16px', async ({ page, context }) => {
  await page.setViewportSize(phone);
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    await page.goto('/agents');
    await expect(page.locator('textarea, input[type="text"]').filter({ visible: true }).first()).toBeVisible();
    expect(await smallFields(page), '/agents').toEqual([]);
    await page.goto('/settings');
    await expect(page.locator('input, textarea').filter({ visible: true }).first()).toBeVisible();
    expect(await smallFields(page), '/settings').toEqual([]);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

test('on a computer the fields keep their size', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/auth/login');
  await expect(page.locator('input[name="email"]')).toHaveCSS('font-size', '14px');
});
