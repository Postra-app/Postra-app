import { expect, Page, test } from '@playwright/test';
import { signedIn } from '../helpers';
import { USERS } from '../seed';

// The client's side of an invite link, in a browser with no Postra session:
// the page names who is inviting, "Continue" goes to the platform, and the
// platform's redirect back ends in "Channel Connected" — not in 401.

test.use({ storageState: { cookies: [], origins: [] } });

// The invite link to its end, as the client's browser sees it. The channel is
// removed even when the screen is wrong: one left behind makes four in an
// organisation other tests count three in.
const connectFromInvite = async (
  page: Page,
  code: string,
  beforeContinue: () => Promise<void> = async () => undefined
) => {
  const a = await signedIn('a');
  const invited = async () =>
    (
      (await (await a.get('/integrations/list')).json()).integrations as {
        id: string;
        name: string;
      }[]
    ).find((c) => c.name === `Invited ${code}`);
  try {
    const { url } = await (await a.get('/integrations/social/mastodon?invite=true')).json();
    const invitePath = new URL(url).pathname;

    await page.goto(invitePath);
    await expect(
      page.getByRole('heading', { name: `${USERS.a.org} invited you to connect Mastodon` })
    ).toBeVisible();
    await beforeContinue();
    // Through our backend (which marks this browser) on to the platform's
    // consent screen — the end of our part. Take the state it was given and
    // come back the way the platform would.
    await page.getByRole('link', { name: 'Continue to Mastodon' }).click();
    await page.waitForURL(/localhost:58080\/oauth\/authorize/);
    const state = new URL(page.url()).searchParams.get('state');
    expect(state).toBeTruthy();

    await page.goto(`/integrations/social/mastodon?code=${code}&state=${state}`);
    await expect(page.getByText('Channel Connected!')).toBeVisible();
    // The heading once, then a sentence — not "Channel connected" a second time.
    await expect(page.getByText('channel has been successfully connected')).toBeVisible();
    await expect(page.getByText('Channel connected', { exact: true })).toHaveCount(0);
    expect(await invited(), 'the channel is in the inviting organisation').toBeTruthy();
  } finally {
    const added = await invited();
    if (added) {
      await a.delete('/integrations', { data: { id: added.id } });
    }
    await a.dispose();
  }
};

test('a client without an account connects a channel from an invite link', async ({
  page,
}) => {
  await connectFromInvite(page, 'uiinvitee');
});

// A signed-out request is answered with "delete the auth cookie". A browser
// that keeps the cookie with no value instead (WebKit on Linux does) was taken
// for signed in by its name: the channel was connected and the client landed
// on the sign-in page.
test('an auth cookie with no value is not a session: the client still sees "Channel Connected!"', async ({
  page,
  context,
}) => {
  await connectFromInvite(page, 'uiemptyauth', () =>
    context.addCookies([{ name: 'auth', value: '', url: 'http://localhost:54000' }])
  );
});

// "Continue" was a button that navigated from a click handler: tapped after
// the page streamed in but before React hydrated it (a slow phone, or this
// suite under load) it did nothing. Never hydrating at all — the app's
// script bundles blocked, the streamed HTML still in place — a link must
// still get the client to the platform.
test('"Continue" works before the page has hydrated', async ({ page }) => {
  const a = await signedIn('a');
  const { url } = await (await a.get('/integrations/social/mastodon?invite=true')).json();
  await a.dispose();

  await page.route('**/_next/static/chunks/**', (route) => route.abort());
  await page.goto(new URL(url).pathname);
  await page.getByRole('link', { name: 'Continue to Mastodon' }).click();
  await page.waitForURL(/localhost:58080\/oauth\/authorize/);
  expect(new URL(page.url()).searchParams.get('state')).toBeTruthy();
});

// The page capitalised the identifier: "invited you to connect Linkedin",
// "Tiktok", "Youtube". It names the platform as the platform does.
test('the invite page names the platform properly', async ({ page }) => {
  const a = await signedIn('a');
  for (const [id, name] of [
    ['linkedin', 'LinkedIn'],
    ['youtube', 'YouTube'],
  ]) {
    const res = await a.get(`/integrations/social/${id}?invite=true`);
    expect(res.ok()).toBeTruthy();
    const { url } = await res.json();
    await page.goto(new URL(url).pathname);
    await expect(
      page.getByRole('heading', { name: `${USERS.a.org} invited you to connect ${name}` })
    ).toBeVisible();
  }
});

// Meta's platforms show their checklist on the invite page too. Its "Done -
// continue" was still a button with a click handler, so the fix above never
// reached the invites sent most often: a client who tapped before the page
// hydrated stayed where they were.
test('"Done - continue" on a Facebook invite works before the page has hydrated', async ({
  page,
  context,
}) => {
  const a = await signedIn('a');
  const { url } = await (await a.get('/integrations/social/facebook?invite=true')).json();
  await a.dispose();

  // Leaving for facebook.com is the end of our part; stop there.
  let reachedMeta = '';
  await context.route(/facebook\.com/, (route) => {
    reachedMeta = route.request().url();
    return route.abort();
  });
  await page.route('**/_next/static/chunks/**', (route) => route.abort());

  await page.goto(new URL(url).pathname);
  await expect(
    page.getByRole('heading', { name: `${USERS.a.org} invited you to connect Facebook` })
  ).toBeVisible();
  await expect(page.getByText('Facebook only lets apps publish to Pages.')).toBeVisible();
  // Nowhere to go back to on this page, so no "Not yet".
  await expect(page.getByText('Not yet - show me how')).toHaveCount(0);
  await page.getByRole('link', { name: 'Done - continue' }).click();
  await expect.poll(() => reachedMeta, { timeout: 15_000 }).toContain('facebook.com');
});

// The agency's side: the link button next to Add Channel, a platform, a link
// on the clipboard that opens the client's page. Only the client's half had a
// test. The "copied" notice was English for every reader (no t()), so a
// Polish workspace read it in English.
for (const [lang, notice] of [
  ['en', 'Invite link copied to clipboard. It will be valid for 1 hour.'],
  ['pl', 'Link zaproszenia skopiowany do schowka. Jest ważny przez 1 godzinę.'],
] as const) {
  test(`the agency copies an invite link from the calendar (${lang})`, async ({
    browser,
    baseURL,
    browserName,
  }) => {
    const a = await signedIn('a');
    // Only Chromium knows these permission names; Firefox and WebKit allow a
    // clipboard write from a click without them and throw on the grant.
    const context = await browser.newContext(
      browserName === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}
    );
    // What the page put on the clipboard, read back without the permission
    // to read the clipboard (which only Chromium grants).
    await context.addInitScript(() => {
      // copy-to-clipboard selects the text and runs the copy command.
      document.addEventListener('copy', () => {
        (window as any).__copied = document.getSelection()?.toString();
      });
      const write = navigator.clipboard?.writeText?.bind(navigator.clipboard);
      if (!write) return;
      navigator.clipboard.writeText = (text: string) => {
        (window as any).__copied = text;
        return write(text);
      };
    });
    await context.addCookies((await a.storageState()).cookies);
    await context.addCookies([{ name: 'i18next', value: lang, url: baseURL! }]);
    const page = await context.newPage();
    await page.goto('/launches');
    const button = page.getByRole('button', {
      name:
        lang === 'pl'
          ? 'Wyślij klientowi link zaproszenia do dodania kanału'
          : 'Send your client an invite link to add a channel',
    });
    await button.click();
    await page.getByRole('dialog').getByText('Mastodon', { exact: true }).click();
    // The client's account may be on any server; the usual one is filled in.
    await expect(page.locator('input[name=server]')).toHaveValue('localhost:58080');
    await page.locator('input[name=server]').press('Enter');
    await expect(page.getByText(notice)).toBeVisible();

    const link: string = await page.evaluate(() => (window as any).__copied);
    expect(link).toMatch(/\/connect\/mastodon\/[0-9a-f]{64}$/);
    // The client, with no session, sees who is inviting.
    const client = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const clientPage = await client.newPage();
    await clientPage.goto(new URL(link).pathname);
    await expect(
      clientPage.getByRole('heading', { name: new RegExp(`${USERS.a.org} .*Mastodon`) })
    ).toBeVisible();
    await client.close();
    await context.close();
    await a.dispose();
  });
}
