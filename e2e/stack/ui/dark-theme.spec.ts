import { expect, Page, test } from '@playwright/test';
import { animationsFinished } from './ui-helpers';
import { lowContrastText } from './contrast';

// The dark theme, in the four places where text was dimmed below 4.5:1: a
// channel that waits unchosen in a side list was drawn at a third or a fifth
// of its strength, a channel of a higher plan at under half, and a platform's
// name on Analytics in its brand colour, which for LinkedIn or Pinterest is a
// dark colour on a dark page.
const settled = async (page: Page) => {
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveTitle(/\S/);
  await animationsFinished(page);
};

const channelsOf = async (page: Page, platforms: string[]) => {
  await page.route('**/api/integrations/list', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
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

test.beforeEach(async ({ context }) => {
  await context.addCookies([{ name: 'mode', value: 'dark', url: 'http://localhost:54000' }]);
});

test('dark theme: channels the assistant does not use can be read', async ({ page }) => {
  await page.goto('/agents');
  await settled(page);
  await expect(page.locator('body')).toHaveClass(/\bdark\b/);
  await expect(page.locator('.agent-side-item').first()).toBeVisible();
  expect(await lowContrastText(page)).toEqual([]);
});

test('dark theme: channels of a higher plan can be read in the list of channels to add', async ({ page }) => {
  // A plan without the three channels that start on Pro.
  await page.route('**/api/user/self', async (route) => {
    const response = await route.fetch();
    const user = await response.json();
    await route.fulfill({ response, json: { ...user, tier: { ...user.tier, current: 'STANDARD' } } });
  });
  await page.goto('/launches');
  await page.getByRole('button', { name: /Add Channel/i }).first().click();
  await expect(page.getByRole('dialog').first()).toBeVisible();
  await settled(page);
  expect(await lowContrastText(page)).toEqual([]);
});

test('dark theme: channels that wait unchosen on /plugs can be read', async ({ page }) => {
  await channelsOf(page, ['tiktok', 'threads', 'facebook']);
  await page.route('**/api/integrations/plug/list', (route) =>
    route.fulfill({
      json: { plugs: ['tiktok', 'threads', 'facebook'].map((identifier) => ({ identifier, plugs: [] })) },
    })
  );
  await page.goto('/plugs');
  await settled(page);
  await expect(page.locator('.side-item-idle')).toHaveCount(2);
  expect(await lowContrastText(page)).toEqual([]);
});

test('dark theme: the names of platforms on /analytics can be read', async ({ page }) => {
  await channelsOf(page, ['linkedin', 'pinterest', 'facebook']);
  await page.goto('/analytics');
  await settled(page);
  await expect(page.locator('.analytics-platform-label').first()).toBeVisible();
  expect(await lowContrastText(page)).toEqual([]);
});
