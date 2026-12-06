import { expect, test } from '@playwright/test';

// The sign-up, sign-in and reset forms on the narrowest phones. The page
// hides what runs past its edge, so a form wider than the screen would not
// scroll sideways: its right side would be cut off. Measured on the fields
// and buttons, which the sideways-scroll check cannot see.
test.use({ storageState: { cookies: [], origins: [] }, isMobile: true, hasTouch: true });

for (const width of [320, 360, 390]) {
  test.describe(() => {
    test.use({ viewport: { width, height: 740 } });
    for (const path of ['/auth/register', '/auth/login', '/auth/forgot']) {
      test(`${width} px: every field and button of ${path} is on the screen @safari`, async ({ page }) => {
        await page.goto(path);
        await expect(page.locator('input').first()).toBeVisible({ timeout: 20_000 });
        const past = await page.evaluate((screen) =>
          [...document.querySelectorAll('input, button, a')]
            .map((el) => ({ el, r: el.getBoundingClientRect() }))
            .filter(({ r }) => r.width > 0 && (r.right > screen + 0.5 || r.left < -0.5))
            .map(({ el, r }) => `${el.tagName.toLowerCase()} ${(el.textContent || (el as HTMLInputElement).name || '').trim().slice(0, 24)} → ${Math.round(r.right)}px`),
          width
        );
        expect(past).toEqual([]);
      });
    }
  });
}
