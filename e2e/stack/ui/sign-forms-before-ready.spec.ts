import { expect, Page, test } from '@playwright/test';

// The sign-in and sign-up pages are drawn by the server and come alive when
// their scripts have loaded. On a slow connection people type and click
// before that.
const PASSWORD = 'Stack-tests-T-1';
const address = () =>
  `198.51.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

test.use({ storageState: { cookies: [], origins: [] } });

/** The page as it is until its scripts arrive: call the result to let them. */
const holdScripts = async (page: Page) => {
  let ready = () => {};
  const scripts = new Promise<void>((resolve) => (ready = resolve));
  await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    await scripts;
    await route.continue().catch(() => {}); // the page was left meanwhile
  });
  return ready;
};

for (const [path, button] of [
  ['/auth/login', 'Sign in'],
  ['/auth/register', 'Create Account'],
]) {
  test(`${path}: pressed before the page is ready, the password stays out of the address @safari`, async ({ page }) => {
    const ready = await holdScripts(page);
    const sent: { method: string; url: string }[] = [];
    page.on('request', (r) => {
      if (r.isNavigationRequest()) sent.push({ method: r.method(), url: r.url() });
    });
    await page.goto(path, { waitUntil: 'commit' });
    await page.getByPlaceholder('Email Address').fill('early@example.com');
    await page.getByPlaceholder('Password', { exact: true }).fill(PASSWORD);
    await page
      .getByRole('button', { name: button, exact: true })
      .click({ noWaitAfter: true });
    await expect.poll(() => sent.length, { timeout: 5_000 }).toBe(2);
    expect(sent[1].url).not.toContain(PASSWORD);
    // And the form is there again, working.
    ready();
    await expect(page.getByPlaceholder('Email Address')).toBeVisible();
  });
}

test('a tick made before the page is ready counts @safari', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': address() });
  const ready = await holdScripts(page);
  await page.goto('/auth/register', { waitUntil: 'commit' });
  const terms = page.getByRole('checkbox', { name: /I accept the Terms of Service/ });
  await page.getByPlaceholder('Email Address').fill(`early${Date.now()}${test.info().parallelIndex}@example.com`);
  await page.getByPlaceholder('Password', { exact: true }).fill(PASSWORD);
  await terms.click();
  ready();
  // Shown by the page's own code, for a password it has read.
  await expect(page.getByText('Strong', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(terms).toBeChecked();
  await page.getByRole('button', { name: 'Create Account' }).click();
  await expect(page).not.toHaveURL(/\/auth\/register/, { timeout: 20_000 });
});
