import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// One LinkedIn (or Facebook, Google Business) login can manage several pages.
// The picker after the sign-in takes several, up to the free slots; a page
// that is already a channel takes none.
test.use({ storageState: { cookies: [], origins: [] } });

const signedInto = async (context: BrowserContext, org: Awaited<ReturnType<typeof throwawayOrg>>) =>
  context.addCookies((await org.api.storageState()).cookies);

const pages = [
  { id: 'o1', pageId: 'o1', username: 'alpha', name: 'Alpha Bakery', connected: false },
  { id: 'o2', pageId: 'o2', username: 'bravo', name: 'Bravo Cafe', connected: false },
  { id: 'o3', pageId: 'o3', username: 'charlie', name: 'Charlie Studio', connected: true },
];

const answerSignIn = async (page: Page, id: string) => {
  await page.route('**/api/integrations/social-connect/linkedin-page/handoff*', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/integrations/social-connect/linkedin-page', (route) =>
    route.fulfill({ json: { id, inBetweenSteps: true, pages, multiAdd: true, maxNew: 1 } })
  );
};
const tile = (page: Page, name: string) => page.locator('[aria-selected]').filter({ hasText: name });

test('several LinkedIn Pages are picked after one sign-in and saved in one request', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 4, channels: 0 });
  try {
    await signedInto(context, org);
    await answerSignIn(page, 'login-1');
    const saves: unknown[] = [];
    await page.route('**/api/integrations/provider/login-1/connect', (route) => {
      saves.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { success: true, failed: [] } });
    });
    await page.goto('/integrations/social/linkedin-page?code=c&state=s');
    await expect(page.getByText('Select LinkedIn Page(s):')).toBeVisible({ timeout: 20_000 });

    await tile(page, 'Alpha Bakery').click();
    // One free slot: the next new Page waits, the connected one does not.
    await expect(tile(page, 'Bravo Cafe')).toHaveAttribute('aria-disabled', 'true');
    await tile(page, 'Bravo Cafe').click({ force: true });
    await expect(tile(page, 'Bravo Cafe')).toHaveAttribute('aria-selected', 'false');
    await tile(page, 'Charlie Studio').click();
    await expect(tile(page, 'Charlie Studio')).toHaveAttribute('aria-selected', 'true');

    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/\/launches/, { timeout: 20_000 });
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ pages: [{ page: 'o1' }, { page: 'o3' }] });
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

test('when no picked page could be added, the list stays with the reason', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 4, channels: 0 });
  try {
    await signedInto(context, org);
    await answerSignIn(page, 'login-2');
    await page.route('**/api/integrations/provider/login-2/connect', (route) =>
      route.fulfill({
        status: 201,
        json: {
          success: false,
          failed: [
            { index: 0, error: 'This page could not be loaded, please try again' },
            { index: 1, error: 'This page could not be loaded, please try again' },
          ],
        },
      })
    );
    await page.goto('/integrations/social/linkedin-page?code=c&state=s');
    await tile(page, 'Alpha Bakery').click({ timeout: 20_000 });
    await tile(page, 'Charlie Studio').click();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'This page could not be loaded, please try again' })
    ).toBeVisible();
    await expect(page).toHaveURL(/\/integrations\/social\/linkedin-page/);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});
