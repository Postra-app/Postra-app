import { expect, type Page, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Deleting the account (Settings, with the password) landed on the sign-in
// page with no word on whether it had worked.
test.use({ storageState: { cookies: [], origins: [] } });

// The cards above are still filling in when the button is first there, so it
// can move from under the click: clicked until the request goes out.
const deleteAccount = (page: Page) =>
  expect(async () => {
    const sent = page.waitForRequest((request) => request.url().endsWith('/user/delete'), { timeout: 2_000 });
    sent.catch(() => undefined);
    await page.getByRole('button', { name: 'Delete my account' }).click({ timeout: 2_000 });
    await sent;
  }).toPass({ timeout: 15_000 });

test('after deleting the account the sign-in page says it was deleted', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    await page.goto('/settings');
    await page.locator('#confirm-delete-account').fill('DELETE');
    const password = page.locator('#delete-account-password');
    if (await password.isVisible().catch(() => false)) await password.fill('Stack-tests-T-1');
    await deleteAccount(page);
    await expect(page).toHaveURL(/\/auth\/login\?deleted=1/, { timeout: 20_000 });
    await expect(page.getByRole('status').filter({ hasText: 'Your account has been deleted' })).toBeVisible();
  } finally {
    await org.remove().catch(() => undefined);
    await prisma.$disconnect();
  }
});

// Another request still on its way when the account is deleted comes back
// refused. Its answer sent the browser to the plain sign-in page, over the one
// that says the account was deleted.
test('a late refused request does not replace the page that says it was deleted', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    let release = () => {};
    const deleted = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await page.route('**/api/announcements**', async (route) => {
      held += 1;
      await deleted;
      await route.fulfill({ status: 401, headers: { logout: 'true' }, json: {} });
    });
    await page.route('**/auth/login?deleted=1', async (route) => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    await page.goto('/settings');
    await page.locator('#confirm-delete-account').fill('DELETE');
    await page.locator('#delete-account-password').fill('Stack-tests-T-1');
    await expect.poll(() => held).toBeGreaterThan(0);
    await deleteAccount(page);
    await expect(page.getByRole('status').filter({ hasText: 'Your account has been deleted' })).toBeVisible();
  } finally {
    await org.remove().catch(() => undefined);
    await prisma.$disconnect();
  }
});
