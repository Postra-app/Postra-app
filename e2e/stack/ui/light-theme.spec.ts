import { expect, Page, test } from '@playwright/test';
import { animationsFinished } from './ui-helpers';
import { lowContrastText } from './contrast';

// The light theme, measured: every piece of text on the screens a customer
// lives in reaches 4.5:1 against what is painted behind it (3:1 for large
// text). Most of the app is styled for the dark theme with white at a few per
// cent and text at half strength; on a light page that was grey at 3.5:1,
// sky blue at 1.5:1 and white on white.
const SCREENS = [
  '/launches',
  '/launches?display=day',
  '/launches?display=month',
  '/launches?display=list',
  '/settings',
  '/billing',
  '/media',
  '/analytics',
  '/agents',
  '/autopost',
  '/plugs',
  '/help',
];

const settled = async (page: Page) => {
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveTitle(/\S/);
  await animationsFinished(page);
};

test.beforeEach(async ({ context }) => {
  await context.addCookies([{ name: 'mode', value: 'light', url: 'http://localhost:54000' }]);
});

for (const screen of SCREENS) {
  test(`light theme, text can be read: ${screen}`, async ({ page }) => {
    await page.goto(screen);
    await settled(page);
    await expect(page.locator('body')).toHaveClass(/\blight\b/);
    expect(await lowContrastText(page)).toEqual([]);
  });
}

test('light theme, text can be read: the window for a new post', async ({ page }) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: /Create Post/i }).first().click();
  await expect(page.getByRole('dialog').first()).toBeVisible();
  await settled(page);
  expect(await lowContrastText(page)).toEqual([]);
});

test('light theme, text can be read: the list of channels to add', async ({ page }) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: /Add Channel/i }).first().click();
  await expect(page.getByRole('dialog').first()).toBeVisible();
  await settled(page);
  expect(await lowContrastText(page)).toEqual([]);
});

// What an account in use shows and a new one does not: a streak in the top
// bar, more than one announcement, and channels with a page on Analytics and
// in Plugs. Answered in this browser only.
const accountInUse = async (page: Page, colour: 'INFO' | 'WARNING' | 'ERROR' = 'INFO') => {
  await page.route('**/api/user/self', async (route) => {
    const response = await route.fetch();
    const user = await response.json();
    await route.fulfill({
      response,
      json: { ...user, streakSince: new Date(Date.now() - 12 * 86_400_000).toISOString() },
    });
  });
  await page.route('**/api/announcements', (route) =>
    route.fulfill({
      json: ['Second notice', 'First notice'].map((title, index) => ({
        id: `light-theme-${colour}-${index}`,
        title,
        description: 'Details of the notice.',
        color: colour,
        createdAt: new Date(Date.now() - index * 60_000).toISOString(),
      })),
    })
  );
  await page.route('**/api/integrations/list', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const platforms = ['tiktok', 'threads', 'facebook'];
    await route.fulfill({
      response,
      json: {
        ...body,
        integrations: body.integrations.map((channel: object, index: number) => ({
          ...channel,
          identifier: platforms[index % platforms.length],
        })),
      },
    });
  });
};

for (const colour of ['INFO', 'WARNING', 'ERROR'] as const) {
  test(`light theme, an account in use: streak and two ${colour} announcements`, async ({ page }) => {
    await accountInUse(page, colour);
    await page.goto('/launches');
    await settled(page);
    await expect(page.getByText('(+1 more)')).toBeVisible();
    await expect(page.locator('[data-tooltip-content*="streak"]')).toBeVisible();
    expect(await lowContrastText(page)).toEqual([]);
  });
}

test('light theme, an account in use: the channel list on /analytics', async ({ page }) => {
  await accountInUse(page);
  await page.goto('/analytics');
  await settled(page);
  await expect(page.getByText('TikTok', { exact: true })).toBeVisible();
  expect(await lowContrastText(page)).toEqual([]);
});

test('light theme, an account in use: the channel list on /plugs', async ({ page }) => {
  await accountInUse(page);
  await page.route('**/api/integrations/plug/list', (route) =>
    route.fulfill({
      json: { plugs: ['tiktok', 'threads', 'facebook'].map((identifier) => ({ identifier, plugs: [] })) },
    })
  );
  await page.goto('/plugs');
  await settled(page);
  // One channel is chosen, the other two wait dimmed.
  await expect(page.locator('.side-item-idle')).toHaveCount(2);
  expect(await lowContrastText(page)).toEqual([]);
});

// A bar drawn as white at 40% on a track of white at 10%: both turned into the
// same faint shade, and the bar's length could not be read.
test('light theme: the filled part of a bar stands apart from its track', async ({ page }) => {
  await page.goto('/launches');
  await settled(page);
  const [track, fill] = await page.evaluate(() =>
    ['bg-white/10', 'bg-white/40'].map((name) => {
      const el = document.createElement('div');
      el.className = name;
      document.body.appendChild(el);
      const colour = getComputedStyle(el).backgroundColor;
      el.remove();
      return Number(/[/,]\s*([\d.]+)\)$/.exec(colour)?.[1] ?? 1);
    })
  );
  expect(track).toBeLessThan(0.15);
  expect(fill).toBeGreaterThan(track * 3);
});

// The measure has to be able to fail.
test('the measure reports pale text and leaves readable text alone', async ({ page }) => {
  await page.goto('/launches');
  await settled(page);
  await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:#ffffff;padding:8px;font-size:14px';
    probe.innerHTML =
      '<span style="color:#9ca3af">Pale probe text</span> <span style="color:#0f172a">Readable probe text</span>';
    document.body.appendChild(probe);
  });
  const found = await lowContrastText(page);
  expect(found.filter((line) => line.includes('probe text'))).toEqual([
    expect.stringContaining('"Pale probe text"'),
  ]);
});
