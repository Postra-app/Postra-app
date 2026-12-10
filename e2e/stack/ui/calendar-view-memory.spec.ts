import { expect, test } from '@playwright/test';
import { database } from '../helpers';
import { USERS } from '../seed';

// The calendar remembers the view its user chose. A narrow window shows the
// list whatever was chosen, and that must not replace the choice.
test.use({ viewport: { width: 1280, height: 900 } });

const withPost = async (run: (text: string) => Promise<void>) => {
  const prisma = database();
  const channel = await prisma.integration.findUniqueOrThrow({ where: { id: USERS.a.channel.id } });
  const text = `View memory ${Date.now()}`;
  const post = await prisma.post.create({
    data: {
      organizationId: channel.organizationId,
      integrationId: channel.id,
      group: `view-memory-${Date.now()}`,
      content: `<p>${text}</p>`,
      publishDate: new Date(Date.now() + 3_600_000),
    },
  });
  try {
    await run(text);
  } finally {
    await prisma.post.delete({ where: { id: post.id } }).catch(() => undefined);
    await prisma.$disconnect();
  }
};

test('a window that was narrow for a moment goes back to the week and keeps it', async ({ page }) => {
  await withPost(async (text) => {
    const week = page.getByLabel('Week', { exact: true });
    await page.goto('/launches');
    await expect(week).toBeVisible();

    // Narrow, as a phone or a window pushed to the side: the list.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(week).toHaveCount(0);
    await expect(page.getByText(text).first()).toBeVisible();

    // Wide again: the week, now and after the page is opened again.
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(week).toBeVisible();
    await page.goto('/launches');
    await expect(week).toBeVisible();
    const saved = (await page.context().cookies()).find((cookie) => cookie.name === 'calendar-display');
    expect(saved?.value ?? 'week').toBe('week');
  });
});

test('the list of posts arrives without moving what is on the page', async ({ page }) => {
  await withPost(async (text) => {
    await page.goto('/launches?display=list');
    await expect(page.getByText(text).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    const shift = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let total = 0;
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as any[]) {
              if (!entry.hadRecentInput) {
                total += entry.value;
              }
            }
          });
          observer.observe({ type: 'layout-shift', buffered: true });
          setTimeout(() => {
            observer.disconnect();
            resolve(total);
          }, 500);
        })
    );
    // 0.1 is where a page stops counting as stable.
    expect(shift).toBeLessThan(0.1);
  });
});
