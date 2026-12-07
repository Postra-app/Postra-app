import { expect, test } from '@playwright/test';

// The company field of the sign-up is optional. Left empty, the account is
// still created and the workspace is named after the part of the address
// before the @, which is what the workspace switcher shows.
test.use({
  storageState: { cookies: [], origins: [] },
  // Sign-ups are limited per address per day; each run, in each engine, comes
  // from its own.
  extraHTTPHeaders: {
    'x-forwarded-for': `198.23.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
  },
});

test('a sign-up without a company creates the account and names the workspace @safari', async ({ page }) => {
  const local = `nocompany${Date.now()}`;
  await page.goto('/auth/register');
  await expect(page.getByPlaceholder('Company (optional)')).toBeVisible({ timeout: 20_000 });
  await page.getByPlaceholder('Email Address').fill(`${local}@example.com`);
  await page.getByPlaceholder('Password', { exact: true }).fill('Stack-tests-T-1');
  await page.getByRole('checkbox', { name: /I accept the Terms of Service/ }).click();
  await page.getByRole('button', { name: 'Create Account' }).click();

  await expect(page).not.toHaveURL(/\/auth\/register/, { timeout: 30_000 });
  const orgs = await page.request.get('/api/user/organizations');
  expect(orgs.ok()).toBe(true);
  expect((await orgs.json()).map((o: { name: string }) => o.name)).toEqual([local]);
});
