import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Instagram refuses a Trial Reel on an account with fewer than 200 followers,
// so the composer offers the option only where it can work.
test.use({ storageState: { cookies: [], origins: [] } });

for (const provider of ['instagram', 'instagram-standalone']) {
  for (const offered of [false, true]) {
    test(`${provider}: Trial Reel is ${offered ? 'offered' : 'hidden'}`, async ({ page, context }) => {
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
        // Hidden until Instagram answers, so the answer has to be in first.
        await expect.poll(() => asked).toBe(true);
        await expect(page.getByRole('checkbox', { name: 'Made with AI' })).toBeVisible();
        await expect(page.getByRole('checkbox', { name: /^Trial Reel/ })).toHaveCount(offered ? 1 : 0);
      } finally {
        await org.remove();
        await prisma.$disconnect();
      }
    });
  }
}
