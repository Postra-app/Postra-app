import { expect, test } from '@playwright/test';
import { createDraft, signedIn, stateFile } from '../helpers';

// A tablet has nothing to hover with, and a day's column in the week view is
// about 60 px wide, so Preview and Duplicate on a post's tile could not be
// reached by touch. One button on the tile opens them as a list.
test.use({ storageState: stateFile('b'), hasTouch: true });

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
// An hour of its own for each test: other specs put their drafts two days
// ahead at the current time, and a crowded hour hides posts behind "Show more".
const slot = (hour: number) => {
  const day = new Date(Date.now() + 3 * 86_400_000);
  day.setUTCHours(hour, 10, 0, 0);
  return day;
};
const weekAddress = (day: Date) => {
  const monday = new Date(day);
  monday.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  const sunday = new Date(monday.getTime() + 6 * 86_400_000);
  return `/launches?display=week&startDate=${isoDay(monday)}&endDate=${isoDay(sunday)}`;
};

for (const [width, hour] of [[768, 3], [1024, 4], [1100, 5]]) {
  test(`${width} px, touch: a tile's actions open as a list`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const api = await signedIn('b');
    const text = `Touch menu ${width} ${Date.now()}`;
    const post = await createDraft(api, 'b', text, slot(hour));
    try {
      await page.goto(weekAddress(slot(hour)));
      const tile = page.locator('.group', { has: page.locator('[role=button]', { hasText: text }) }).last();
      const more = tile.getByRole('button', { name: 'Post actions' });
      await expect(more).toBeVisible();
      // Wholly inside its own tile, and large enough to hit (WCAG 2.5.8: 24 px).
      const [button, box] = [(await more.boundingBox())!, (await tile.boundingBox())!];
      expect(button.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(24);

      // Nothing in the tile runs into the next day's column.
      const spill = await tile.evaluate((el) => {
        const right = el.getBoundingClientRect().right;
        return [...el.querySelectorAll('.launches-post-tile *:not(.sr-only)')]
          .filter((e) => e.getBoundingClientRect().right > right + 1)
          .map((e) => (e.textContent || e.tagName).trim().slice(0, 20));
      });
      expect(spill).toEqual([]);

      await more.tap();
      const menu = page.getByRole('menu', { name: 'Post actions' });
      await expect(menu.getByRole('menuitem')).toHaveText(['Preview Post', 'Duplicate Post', 'Delete Post']);
      const list = (await menu.boundingBox())!;
      expect(list.x).toBeGreaterThanOrEqual(0);
      expect(list.x + list.width).toBeLessThanOrEqual(width);

      // From the keyboard: the first item has focus, arrows move through the
      // list and round its end, Escape closes it and goes back to the button.
      const item = (name: string) => menu.getByRole('menuitem', { name });
      await expect(item('Preview Post')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(item('Duplicate Post')).toBeFocused();
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowDown');
      await expect(item('Preview Post')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(more).toBeFocused();

      await more.tap();
      await menu.getByRole('menuitem', { name: 'Duplicate Post' }).tap();
      await expect(menu).toHaveCount(0);
      await expect(page.locator('.ProseMirror').first()).toContainText(text);
    } finally {
      await api.delete(`/posts/${post.group}`);
      await api.dispose();
    }
  });
}

test.describe('with a mouse', () => {
  test.use({ hasTouch: false });
  test('the icons stay and there is no extra button', async ({ page }) => {
    const api = await signedIn('b');
    const text = `Mouse tile ${Date.now()}`;
    const post = await createDraft(api, 'b', text, slot(6));
    try {
      await page.goto(weekAddress(slot(6)));
      const tile = page.locator('.group', { has: page.locator('[role=button]', { hasText: text }) }).last();
      await tile.hover();
      await expect(tile.getByRole('button', { name: 'Duplicate Post' })).toBeVisible();
      await expect(tile.getByRole('button', { name: 'Post actions' })).toBeHidden();
    } finally {
      await api.delete(`/posts/${post.group}`);
      await api.dispose();
    }
  });
});
