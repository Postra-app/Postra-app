import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { database, throwawayOrg } from '../helpers';

// The preview cut a single tall picture to a strip 280 pixels high, so the
// customer could not see what Facebook would show. It is drawn whole, up to
// 4:5; a wide one keeps its own shape.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });

for (const { shape, width, height, ratio } of [
  { shape: '4:5', width: 400, height: 500, ratio: 1.25 },
  { shape: '9:16', width: 360, height: 640, ratio: 1.25 },
  { shape: '16:9', width: 640, height: 360, ratio: 0.5625 },
]) {
  test(`facebook: a single ${shape} picture is shown in its shape`, async ({ page, context }) => {
    const prisma = database();
    const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1, provider: 'facebook' });
    try {
      const name = `facebook-preview-${Date.now()}.png`;
      const buffer = await sharp({ create: { width, height, channels: 3, background: '#3366cc' } })
        .png()
        .toBuffer();
      const up = await org.api.post('/media/upload-simple', {
        multipart: { file: { name, mimeType: 'image/png', buffer } },
      });
      expect(up.status(), await up.text()).toBe(201);

      await context.addCookies((await org.api.storageState()).cookies);
      await page.goto('/launches');
      await page.getByRole('button', { name: 'Create Post' }).first().click();
      const editor = page.getByRole('dialog', { name: 'Post editor' });
      await page.getByRole('img', { name: 'facebook', exact: true }).first().click();
      await editor.locator('[contenteditable="true"]').first().click();
      await page.keyboard.type('Today in the bakery');
      await editor.getByRole('button', { name: 'Insert Media' }).first().click();
      const library = page.getByRole('dialog').filter({ hasText: 'Media Library' });
      await library.getByRole('checkbox', { name, exact: true }).click();
      await library.getByRole('button', { name: 'Add selected media', exact: true }).click();
      await page.getByRole('button', { name: 'Throwaway facebook 0', exact: true }).click();

      const picture = editor.locator('a[target="_blank"] img').last();
      await expect(picture).toBeVisible();
      const shown = () => picture.evaluate((img) => img.clientHeight / img.clientWidth);
      await expect.poll(shown).toBeGreaterThan(ratio - 0.02);
      expect(await shown()).toBeLessThan(ratio + 0.02);
      await page.screenshot({ path: test.info().outputPath('preview.png') });
    } finally {
      await org.remove();
      await prisma.$disconnect();
    }
  });
}
