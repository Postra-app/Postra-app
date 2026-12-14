import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// A Google account without a YouTube channel signs in fine and then has
// nothing to pick. The screen says whose account it was and starts over in
// one press, instead of "select the channel" above an empty list.
test.use({ storageState: { cookies: [], origins: [] } });

const signedInto = async (context: BrowserContext, org: Awaited<ReturnType<typeof throwawayOrg>>) =>
  context.addCookies((await org.api.storageState()).cookies);

const answerSignIn = async (page: Page, extra: Record<string, unknown>) => {
  await page.route('**/api/integrations/social-connect/youtube/handoff*', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/integrations/social-connect/youtube', (route) =>
    route.fulfill({ json: { id: 'half-made', inBetweenSteps: true, pages: [], ...extra } })
  );
};

const watchRestart = async (page: Page) => {
  const calls: string[] = [];
  await page.route('**/api/integrations', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    calls.push(`delete ${route.request().postDataJSON().id}`);
    return route.fulfill({ json: {} });
  });
  await page.route('**/api/integrations/social/youtube', (route) => {
    calls.push('sign-in');
    return route.fulfill({ json: { url: 'https://accounts.google.com/o/oauth2/v2/auth?prompt=select_account' } });
  });
  await page.route('https://accounts.google.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Choose an account</h1>' })
  );
  return calls;
};

test('an account without a channel is named, and one press opens the account list again', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 4, channels: 0 });
  try {
    await signedInto(context, org);
    await answerSignIn(page, { name: 'Corner Café & Co' });
    const calls = await watchRestart(page);
    await page.goto('/integrations/social/youtube?code=c&state=s');

    await expect(page.getByRole('heading', { name: 'No YouTube channel on this Google account' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('You signed in as Corner Café & Co. Connect again and choose the Google account that has your YouTube channel.')).toBeVisible();
    await expect(page.getByText(/Select the YouTube page or account/)).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('youtube-wrong-account.png') });

    await page.getByRole('button', { name: 'Try another Google account' }).click();
    await expect(page.getByRole('heading', { name: 'Choose an account' })).toBeVisible();
    // The half-made channel goes first: it holds a slot of the plan.
    expect(calls).toEqual(['delete half-made', 'sign-in']);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

test('when Google did not send the list, the screen does not say there is no channel', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 4, channels: 0 });
  try {
    await signedInto(context, org);
    await answerSignIn(page, { name: 'Corner Café & Co', pagesFailed: true });
    await page.goto('/integrations/social/youtube?code=c&state=s');
    await expect(page.getByRole('heading', { name: "We couldn't load your YouTube channels" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/No YouTube channel on this/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Connect again' })).toBeVisible();
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});
