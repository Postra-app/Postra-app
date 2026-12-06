import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// The first window after signup, "Connect Your Channels", on a phone: the
// channel tiles stood in nine columns at 390 px, about 20 px each, with the
// names written over one another (a trial on an iPhone, 2026-12-06).
test.use({ storageState: { cookies: [], origins: [] } });

const phone = { width: 390, height: 844 };

test('on a phone the first window shows the channel tiles readable, side by side', async ({ page, context }) => {
  await page.setViewportSize(phone);
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 0, isTrailing: true });
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    await page.goto('/launches?onboarding=true');
    await expect(page.getByText('Connect Your Channels')).toBeVisible();
    const cards = page.locator('.launches-provider-card').filter({ visible: true });
    await expect(cards.first()).toBeVisible();
    const boxes = await cards.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        // Everything inside the tile (icon, name, plan badge) stays inside it.
        const inside = [...el.querySelectorAll('*')].every((c) => {
          const k = c.getBoundingClientRect();
          return k.width === 0 || (k.top >= r.top - 1 && k.bottom <= r.bottom + 1);
        });
        return { x: r.x, y: r.y, w: r.width, h: r.height, inside, text: (el as HTMLElement).innerText.trim() };
      })
    );
    expect(boxes.length).toBeGreaterThan(10);
    for (const b of boxes) {
      // wide enough for a name like "Google Business Profile", inside the screen,
      // and tall enough for it
      expect(b.w, b.text).toBeGreaterThanOrEqual(90);
      expect(b.x, b.text).toBeGreaterThanOrEqual(0);
      expect(b.x + b.w, b.text).toBeLessThanOrEqual(phone.width);
      expect(b.inside, `content outside the tile: ${b.text}`).toBe(true);
    }
    // no two tiles on top of each other
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const c = boxes[j];
        const overlap = a.x < c.x + c.w - 1 && c.x < a.x + a.w - 1 && a.y < c.y + c.h - 1 && c.y < a.y + a.h - 1;
        expect(overlap, `${a.text} / ${c.text}`).toBe(false);
      }
    }
    // the way on stays reachable
    await page.getByRole('button', { name: /Continue without channels/ }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: /Continue without channels/ })).toBeInViewport();
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

test('on a computer the same tiles keep their icon and name inside', async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 0, isTrailing: true });
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    await page.goto('/launches?onboarding=true');
    await expect(page.getByText('Connect Your Channels')).toBeVisible();
    const cards = page.locator('.launches-provider-card').filter({ visible: true });
    await expect(cards.first()).toBeVisible();
    const outside = await cards.evaluateAll((els) =>
      els
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return ![...el.querySelectorAll('*')].every((c) => {
            const k = c.getBoundingClientRect();
            return k.width === 0 || (k.top >= r.top - 1 && k.bottom <= r.bottom + 1);
          });
        })
        .map((el) => (el as HTMLElement).innerText.trim())
    );
    expect(outside).toEqual([]);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});
