import { expect, test } from '@playwright/test';
import { database, stateFile, throwawayOrg } from '../helpers';

// The bell: an empty list says so, unread notifications are announced (the
// red dot alone is invisible to a screen reader), opening reads them, and on
// a phone the list fits the screen.
test.describe('a fresh organisation', () => {
  // No notifications from other specs, and its own read marker.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the bell: empty list, unread count, read after opening', async ({
    page,
    context,
  }) => {
    const prisma = database();
    const org = await throwawayOrg(prisma, {
      tier: 'PRO',
      totalChannels: 6,
      channels: 0,
    });
    try {
      await context.addCookies((await org.api.storageState()).cookies);
      await page.goto('/launches');
      const bell = page.getByRole('button', {
        name: 'Notifications',
        exact: true,
      });
      await bell.click();
      await expect(
        page.locator('#notification-popup').getByText('No notifications')
      ).toBeVisible();
      await bell.click();

      await prisma.notifications.createMany({
        data: [
          {
            organizationId: org.orgId,
            content: 'Your post to Bluesky was published.',
          },
          {
            organizationId: org.orgId,
            content: 'Your post to Mastodon failed: rate limited.',
          },
        ],
      });
      await page.reload();
      const unread = page.getByRole('button', {
        name: 'Notifications, 2 unread',
      });
      await expect(unread).toBeVisible();
      await unread.click();
      const popup = page.locator('#notification-popup');
      await expect(
        popup.getByText('Your post to Bluesky was published.')
      ).toBeVisible();
      await expect(
        popup.getByText('Your post to Mastodon failed: rate limited.')
      ).toBeVisible();
      // Unread rows sit on a see-through tint of the accent colour. They used
      // to be a solid block of another colour for the first few seconds.
      const unreadRow = popup
        .getByText('Your post to Bluesky was published.')
        .locator('..');
      expect(
        await unreadRow.evaluate((el) => getComputedStyle(el).backgroundColor)
      ).toMatch(/[/,]\s*0?\.\d+\)$/);

      await page.reload();
      await expect(
        page.getByRole('button', { name: 'Notifications', exact: true })
      ).toBeVisible();

      // Plain text: a link is an anchor labelled without its scheme, and
      // markup quoted from a post title is shown as written, never parsed.
      await prisma.notifications.create({
        data: {
          organizationId: org.orgId,
          content:
            'Post "<b>Launch</b>" published: https://www.example.com/postra/status/42',
        },
      });
      await page.reload();
      await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
      const link = popup.getByRole('link', {
        name: 'example.com/postra/status/42',
      });
      await expect(link).toHaveAttribute(
        'href',
        'https://www.example.com/postra/status/42'
      );
      await expect(popup.getByText('Post "<b>Launch</b>" published:')).toBeVisible();
      await expect(popup.locator('b')).toHaveCount(0);
    } finally {
      await org.remove();
      await prisma.$disconnect();
    }
  });
});

test.describe('on a phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    storageState: stateFile('a'),
  });

  test('the notification list and an announcement fit the screen', async ({
    page,
  }) => {
    await page.route('**/api/announcements', (route) =>
      route.fulfill({
        json: [
          {
            id: 'stack-announcement-phone',
            title:
              'Planned maintenance tonight: publishing pauses for ten minutes at 23:00 UK time',
            description: 'Posts due in that window go out right after.',
            color: 'WARNING',
            createdAt: new Date().toISOString(),
          },
        ],
      })
    );
    await page.goto('/launches');
    expect(await page.evaluate(() => window.innerWidth)).toBe(390);

    const banner = page.getByRole('button', {
      name: /Planned maintenance tonight/,
    });
    await expect(banner).toBeVisible();
    const b = (await banner.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(390);

    await page.getByRole('button', { name: /^Notifications/ }).click();
    const popup = page.locator('#notification-popup');
    await expect(popup).toBeVisible();
    await page.waitForTimeout(400); // fade-in animation
    const p = (await popup.boundingBox())!;
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x + p.width).toBeLessThanOrEqual(390);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(390);
  });

  // The banner says "(+1 more)": the window it opens shows that one too
  // (it used to show only the newest, and the older could not be read).
  test('two announcements: the banner opens both', async ({ page }) => {
    await page.route('**/api/announcements', (route) =>
      route.fulfill({
        json: [
          {
            id: 'stack-announcement-new',
            title: 'New: speak instead of typing',
            description: 'Press the microphone and talk.',
            color: 'INFO',
            createdAt: new Date().toISOString(),
          },
          {
            id: 'stack-announcement-old',
            title: 'Post too long?',
            description: 'Postra now tells you which channel it is too long for.',
            color: 'INFO',
            createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
          },
        ],
      })
    );
    await page.goto('/launches');
    const banner = page.getByRole('button', { name: /New: speak instead of typing/ });
    await expect(banner).toContainText('(+1 more)');
    // The cross sits inside the banner, on the screen, clear of the title.
    const bar = (await banner.boundingBox())!;
    const cross = (await page.getByTestId('announcement-close').boundingBox())!;
    expect(cross.x).toBeGreaterThanOrEqual(bar.x);
    expect(cross.x + cross.width).toBeLessThanOrEqual(bar.x + bar.width);
    expect(cross.x + cross.width).toBeLessThanOrEqual(390);
    await banner.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('New: speak instead of typing');
    await expect(dialog).toContainText('Press the microphone and talk.');
    await expect(dialog.getByRole('heading', { name: 'Post too long?' })).toBeVisible();
    await expect(dialog).toContainText('Postra now tells you which channel it is too long for.');
    await expect(dialog.getByTestId('announcement-detail')).toHaveCount(2);
    // Opened is read: the banner is gone behind the window, both of them.
    await expect(banner).toBeHidden();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(390);
  });
});
