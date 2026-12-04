import { expect, test } from '@playwright/test';

// A video model the trial does not include answers 406, and every member was
// offered "End my trial", which the billing routes refuse to anyone but an
// admin. The answer now says whether this member can act; the app tells a
// plain member to ask an admin. Any request answers 406 here; the app's
// handling is the same for every one.
const answer406 = async (page: import('@playwright/test').Page, body: object) => {
  await page.route('**/api/integrations/list', (route) => route.fulfill({ status: 406, json: body }));
};

test('a plain member is told to ask an admin, not offered "End my trial"', async ({ page }) => {
  await answer406(page, { message: 'This video is not available in trial mode', canManageBillingUi: false });
  await page.goto('/launches');
  await expect(
    page.getByText('This video is not available in trial mode Ask an admin of this organization to change the plan.')
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('End my trial')).toHaveCount(0);
});

test('an admin is still offered to end the trial', async ({ page }) => {
  await answer406(page, { message: 'This video is not available in trial mode', canManageBillingUi: true });
  await page.goto('/launches');
  await expect(page.getByRole('button', { name: 'End my trial' })).toBeVisible({ timeout: 20_000 });
});
