import { expect, test } from '@playwright/test';

// A first visit, before anybody has picked a language. In the UK it is the
// browser's; in Poland (MARKET=pl) it is Polish whatever the browser asks for.
test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-GB' });

const poland = process.env.MARKET === 'pl';

test(`an English browser opens Postra in ${poland ? 'Polish' : 'English'}`, async ({ page, context, baseURL }) => {
  await page.goto('/auth/login');
  await expect(page.locator('html')).toHaveAttribute('lang', poland ? 'pl' : 'en');

  // A picked language wins in both.
  await context.addCookies([{ name: 'i18next', value: poland ? 'en' : 'pl', url: baseURL! }]);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', poland ? 'en' : 'pl');
});
