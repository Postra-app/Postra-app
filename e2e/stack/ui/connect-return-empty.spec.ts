import { expect, test } from '@playwright/test';
import { stateFile } from '../helpers';

// Safari on an iPhone reopened the return address of a platform on its own,
// with no query. The page posted the empty answer and showed our validator's
// words under "Could not add provider": "state should not be null or
// undefinedstate must be a stringcode should not be null or undefined...".
test.use({ storageState: stateFile('a'), viewport: { width: 390, height: 740 } });

for (const provider of ['youtube', 'facebook', 'tiktok-business']) {
  test(`the return address of ${provider} with no answer goes to the calendar`, async ({ page }) => {
    await page.goto(`/integrations/social/${provider}`);
    await expect(page).toHaveURL(/\/launches/);
    await expect(page.getByText('Could not add provider')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Channel' })).toBeVisible();
  });
}

// "Before you connect Facebook" opens on top of "Add Channel". In Chrome on
// Android the lower window's text showed through the upper one.
test('a window opened on top of another has a solid panel', async ({ page }) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Add Channel' }).click();
  await page.locator('.launches-provider-card', { hasText: /^Facebook Page$/ }).click();
  const heading = page.getByText('Before you connect Facebook');
  await expect(heading).toBeVisible();

  const panels = page.getByRole('dialog');
  await expect(panels).toHaveCount(2);
  const alpha = (panel: ReturnType<typeof panels.nth>) =>
    panel.evaluate((node) => {
      const parts = getComputedStyle(node).backgroundColor.match(/[\d.]+/g) || [];
      return parts.length === 4 ? Number(parts[3]) : 1;
    });
  expect(await alpha(panels.nth(1))).toBe(1);
  expect(await alpha(panels.nth(0))).toBeLessThan(1);
});
