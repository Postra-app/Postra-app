import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Media → Preview opened a portrait (9:16) video at the full width of the
// window: on a laptop it ran far below the screen and only part of it could
// be seen. A portrait picture was cropped to fill its frame. Both now fit
// the screen whole.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 720 } });

const files = [
  { kind: 'video', mime: 'video/mp4', file: 'vertical-two-seconds.mp4', selector: 'video[controls]' },
  { kind: 'picture', mime: 'image/png', file: 'vertical.png', selector: 'img[alt="media"]' },
] as const;

for (const f of files) {
  test(`a portrait ${f.kind} in Media → Preview fits the screen whole`, async ({ page, context }) => {
    test.setTimeout(120_000);
    const prisma = database();
    const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
    try {
      const name = `portrait-${Date.now()}-${f.file}`;
      const up = await owner.api.post('/media/upload-simple', {
        multipart: { file: { name, mimeType: f.mime, buffer: readFileSync(join(__dirname, 'fixtures', f.file)) } },
      });
      expect(up.status(), await up.text()).toBe(201);
      await context.addCookies((await owner.api.storageState()).cookies);

      await page.goto('/media');
      await expect(page.getByText(name)).toBeVisible();
      await page.waitForLoadState('networkidle');
      // The caption belongs to the tile; hovering it shows the Preview button.
      await page.getByText(name).hover();
      await page.getByRole('button', { name: 'Preview', exact: true }).filter({ visible: true }).click();

      const shown = page.getByRole('dialog').locator(f.selector);
      await expect(shown).toBeVisible();
      if (f.kind === 'video') {
        await expect.poll(() => shown.evaluate((v: HTMLVideoElement) => v.videoHeight)).toBe(960);
      } else {
        await expect.poll(() => shown.evaluate((i: HTMLImageElement) => i.naturalHeight)).toBe(960);
      }
      const fit = await shown.evaluate((el: HTMLVideoElement | HTMLImageElement) => {
        const r = el.getBoundingClientRect();
        const natural =
          el instanceof HTMLVideoElement ? el.videoWidth / el.videoHeight : el.naturalWidth / el.naturalHeight;
        return {
          inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
          objectFit: getComputedStyle(el).objectFit,
          // the drawn picture keeps its shape: contain inside the box, or the box has its shape
          shape: Math.abs(r.width / r.height - natural) < 0.02,
          box: [Math.round(r.top), Math.round(r.bottom), Math.round(r.width), Math.round(r.height)],
        };
      });
      expect(fit, JSON.stringify(fit)).toMatchObject({ inside: true });
      expect(fit.objectFit === 'contain' || fit.shape, JSON.stringify(fit)).toBe(true);
      await page.waitForTimeout(1000);
      await page.screenshot({ path: `e2e/stack/.results/media-preview-${f.kind}.png` });
    } finally {
      await owner.remove();
      await prisma.$disconnect();
    }
  });
}
