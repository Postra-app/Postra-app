import { expect, Locator, Page, test } from '@playwright/test';

// Between a phone and a desktop: an iPad in portrait (768 and 820 px), in
// landscape (1024 px) and a small laptop window (1100 px). The phone tests
// stop at 767 px and the desktop tests start at 1280, so nothing looked here:
// the channel column was squeezed to a 40px sliver, the view switcher ran off
// the right edge, the weekday names ran into each other, and at 768 px the
// composer left about 110px to write in.

const WIDTHS = [768, 820, 1024, 1100];

// Buttons, links and tabs whose right edge is past the screen. They are
// clipped rather than scrolled to, so the page width alone does not show it.
const controlsCutOff = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    return [...document.querySelectorAll('button, a, [role="tab"]')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > width + 1;
      })
      .map((el) => (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30));
  });

// The middle of the control is the control itself, not something over it or
// the edge of a column that clips it.
const canBeClicked = (control: Locator) =>
  control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  });

for (const width of WIDTHS) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: true });

    test(`${width} px: the calendar keeps its channel column and every control on screen`, async ({ page }) => {
      await page.goto('/launches');
      await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await controlsCutOff(page)).toEqual([]);

      for (const name of ['Create Post', 'Add Channel']) {
        const button = page.getByRole('button', { name, exact: true }).first();
        await expect(button).toBeVisible();
        expect(await canBeClicked(button), name).toBe(true);
      }

      // Each day's heading fits its own column: everything in it stays at
      // least 2px inside the column's edges (today's dot used to sit on the
      // border). Measured on the boxes: scrollWidth differs by engine, for an
      // inline element and for content that reaches into the padding.
      const week = page.getByLabel('Week', { exact: true });
      const headings = await week.evaluate((grid) =>
        [...grid.children].slice(1, 8).map((cell) => {
          const column = cell.getBoundingClientRect();
          return {
            text: (cell as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
            spill: Math.max(
              ...[...cell.querySelectorAll('*')].map((el) => {
                const box = el.getBoundingClientRect();
                return box.width ? Math.round(Math.max(box.right - column.right, column.left - box.left)) + 2 : 0;
              })
            ),
          };
        })
      );
      expect(headings).toHaveLength(7);
      expect(headings.filter((h) => h.spill > 0)).toEqual([]);
    });

    test(`${width} px: the composer leaves room to write and keeps its buttons whole`, async ({ page }) => {
      await page.goto('/launches');
      await page.getByRole('button', { name: 'Create Post', exact: true }).first().click();
      await page.getByRole('img', { name: 'bluesky', exact: true }).first().click();
      const editor = page.locator('.ProseMirror').first();
      await editor.click();
      await page.keyboard.type('Tablet width check');
      expect((await editor.boundingBox())!.width).toBeGreaterThanOrEqual(280);

      expect(await controlsCutOff(page)).toEqual([]);
      for (const name of ['Save as draft', 'Add to Calendar']) {
        const button = page.getByRole('button', { name, exact: true });
        expect(await canBeClicked(button), name).toBe(true);
        // One line of text: the label used to wrap onto three.
        expect((await button.boundingBox())!.height, name).toBeLessThanOrEqual(52);
      }
    });
  });
}
