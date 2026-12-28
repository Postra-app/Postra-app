import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Instagram refuses a Trial Reel on an account with fewer than 200 followers,
// so there the option is greyed out, with the condition in plain sight.
test.use({ storageState: { cookies: [], origins: [] } });

for (const provider of ['instagram', 'instagram-standalone']) {
  for (const offered of [false, true]) {
    test(`${provider}: Trial Reel is ${offered ? 'offered' : 'greyed out'}`, async ({ page, context }) => {
      const prisma = database();
      const org = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 15, channels: 1, provider });
      try {
        await context.addCookies((await org.api.storageState()).cookies);
        let asked = false;
        await page.route('**/api/integrations/function', async (route) => {
          const mine = route.request().postDataJSON()?.name === 'trialReels';
          await route.fulfill({ json: { offered } });
          asked = asked || mine;
        });
        await page.goto('/launches');
        await page.getByRole('button', { name: 'Create Post' }).first().click();
        await page.getByRole('img', { name: provider, exact: true }).first().click();
        await page.getByRole('button', { name: `Throwaway ${provider} 0`, exact: true }).click();
        await page.getByText(`Throwaway ${provider} 0 Settings`).click();
        await expect.poll(() => asked).toBe(true);
        await expect(page.getByRole('checkbox', { name: 'Made with AI' })).toBeVisible();
        const trial = page.getByRole('checkbox', { name: /^Trial Reel/ });
        const condition = page.getByText('Available on public Instagram accounts with at least 200 followers.');
        await expect(condition).toHaveCount(offered ? 0 : 1);
        await trial.click({ force: true });
        await expect(trial).toBeChecked({ checked: offered });
      } finally {
        await org.remove();
        await prisma.$disconnect();
      }
    });
  }
}
