import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// A post without a picture showed a stock photo of pink balloons in the
// Instagram, Pinterest and YouTube previews: it looked like the picture that
// would be posted. The preview shows an empty frame that says
// what the post still needs.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1496, height: 900 } });

for (const [provider, text] of [
  ['instagram', 'Add a photo or video'],
  ['pinterest', 'Add a photo or video'],
  ['youtube', 'Add a video'],
] as const) {
  test(`${provider}: a preview without media says what to add, with no stand-in picture`, async ({ page, context }) => {
    test.setTimeout(120_000);
    const prisma = database();
    const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 1, provider });
    try {
      await page.route('**/api/integrations/function', (route) =>
        route.fulfill({ status: 201, contentType: 'application/json', body: '[]' })
      );
      await context.addCookies((await org.api.storageState()).cookies);
      await page.goto('/launches');
      await page.getByRole('button', { name: 'Create Post' }).click();
      const editor = page.getByRole('dialog', { name: 'Post editor' });
      await page.getByRole('img', { name: provider, exact: true }).first().click();
      await editor.locator('[contenteditable="true"]').first().click();
      await page.keyboard.type('A post without a picture');
      await page.getByRole('button', { name: `Throwaway ${provider} 0`, exact: true }).click();

      const frame = editor.locator('[data-preview="no-media"]');
      await expect(frame).toBeVisible();
      await expect(frame).toHaveText(text);
      const standIn = await editor.evaluate((el) =>
        Array.from(el.querySelectorAll<HTMLElement>('*')).filter((n) => /no-video-youtube/.test(n.style.background + getComputedStyle(n).backgroundImage)).length
      );
      expect(standIn).toBe(0);
      await page.screenshot({ path: `e2e/stack/.results/preview-no-media-${provider}.png` });
    } finally {
      await org.remove();
      await prisma.$disconnect();
    }
  });
}
