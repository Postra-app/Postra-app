import { expect, test } from '@playwright/test';
import { database, signedIn, stateFile } from '../helpers';
import { USERS } from '../seed';

// Adding a channel. Meta platforms first show a checklist; "Not yet — show me
// how" opens help, and the customer comes back and continues. That second
// try used to hit a dead "Done — continue": the checklist stayed on screen
// after "Not yet" with its answer already given.

test('Meta checklist: "Not yet" closes it, and a second try reaches Meta', async ({
  page,
  context,
}) => {
  // Leaving for facebook.com is the end of our part; stop there.
  let reachedMeta = '';
  await context.route(/facebook\.com/, (route) => {
    reachedMeta = route.request().url();
    return route.abort();
  });

  await page.goto('/launches');
  await page.getByRole('button', { name: 'Add Channel' }).click();
  await page.getByText('Facebook Page', { exact: true }).click();
  await expect(page.getByText('Before you connect Facebook')).toBeVisible();

  const help = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Not yet - show me how' }).click();
  await (await help).close();
  await expect(page.getByText('Before you connect Facebook')).toBeHidden();

  // The picker is still there; try again and continue.
  await page.getByText('Facebook Page', { exact: true }).click();
  await page.getByRole('button', { name: 'Done - continue' }).click();
  await expect.poll(() => reachedMeta, { timeout: 15_000 }).toContain('facebook.com');
});

test('declining on the platform says so in plain words, and adds nothing', async ({ page }) => {
  // The return is reported with the platform's code, so the connection
  // funnel knows this attempt ended with Cancel; never with its description.
  const reported = page.waitForRequest(/social-connect\/mastodon\/handoff/);
  await page.goto(
    '/integrations/social/mastodon?error=access_denied&error_description=The+resource+owner+or+authorization+server+denied+the+request.&state=declined'
  );
  await expect(page.getByText('You declined the connection request.')).toBeVisible();
  await expect(page.getByText(/resource owner/)).toHaveCount(0);
  const asked = new URL((await reported).url()).searchParams;
  expect(asked.get('state')).toBe('declined');
  expect(asked.get('error')).toBe('access_denied');
  expect([...asked.keys()].sort()).toEqual(['error', 'state']);
});

// The first step of the connection funnel. Somebody who opens the list and
// picks no platform never reaches the API, so the page says it was opened.
test('opening Add Channel is recorded as the first step of connecting', async ({ page }) => {
  const prisma = database();
  const since = new Date();
  try {
    await page.goto('/launches');
    await page.getByRole('button', { name: 'Add Channel' }).click();
    await expect(page.getByText('Facebook Page', { exact: true })).toBeVisible();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: USERS.a.org } });
    await expect
      .poll(
        () =>
          prisma.featureEvent.findFirst({
            where: { feature: 'channels.add.open', organizationId: org.id, createdAt: { gte: since } },
          }),
        { timeout: 30_000 }
      )
      .toMatchObject({ outcome: 'ok', client: 'web', source: 'browser', browser: expect.stringMatching(/^desktop:/) });
  } finally {
    await prisma.$disconnect();
  }
});

test('cancelling on the sign-in page of LinkedIn says so in our words', async ({ page }) => {
  // LinkedIn has its own codes for Cancel; the page showed "Could not add
  // provider. The user cancelled LinkedIn login".
  await page.goto(
    '/integrations/social/linkedin?error=user_cancelled_login&error_description=The+user+cancelled+LinkedIn+login&state=cancelled'
  );
  await expect(page.getByText('You declined the connection request.')).toBeVisible();
  await expect(page.getByText(/cancelled LinkedIn login/)).toHaveCount(0);
});

test('cancelling on X says so too, without trying to connect', async ({ page }) => {
  // X (OAuth 1.0a) comes back from a cancel with only `denied=<request token>`:
  // no `error`, no `oauth_token`. The page posted an empty state and showed
  // "This connection attempt has expired".
  let posted = false;
  await page.route('**/api/integrations/social-connect/x', (route) => {
    if (route.request().method() === 'POST') posted = true;
    return route.continue();
  });
  await page.goto('/integrations/social/x?denied=request-token-1');
  await expect(page.getByText('You declined the connection request.')).toBeVisible();
  await expect(page.getByText(/connection attempt has expired/)).toHaveCount(0);
  expect(posted).toBe(false);
});

test('a forged or expired callback shows why it failed', async ({ page }) => {
  // The backend answers 400 "This connection attempt has expired…"; the page
  // read that body twice and showed only "Could not add provider".
  await page.goto('/integrations/social/mastodon?code=forged&state=unknown-state');
  await expect(page.getByText(/connection attempt has expired/)).toBeVisible();
});

test('a refused connection shows an error, not an endless spinner', async ({ page }) => {
  // 403 (the session is not a member of the organisation the connection was
  // started for, e.g. an admin viewing a customer), 429 and 5xx are handled
  // by the app-wide fetch, which rejects; the page never caught it and kept
  // "Adding Channel" spinning.
  await page.route('**/api/integrations/social-connect/mastodon', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'This connection does not belong to your organization' }),
        })
      : route.continue()
  );
  await page.goto('/integrations/social/mastodon?code=any&state=another-org');
  // Trying again cannot help with a 403: the page says who can add it.
  await expect(
    page.getByText("This channel can't be added from here. Ask the organization's owner to connect it.")
  ).toBeVisible();
  await expect(page.getByText('An error occurred. Please try again.')).toHaveCount(0);
});

test('a connection that fails on our side still says to try again', async ({ page }) => {
  await page.route('**/api/integrations/social-connect/mastodon', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
      : route.continue()
  );
  await page.goto('/integrations/social/mastodon?code=any&state=any');
  await expect(page.getByText('An error occurred. Please try again.')).toBeVisible();
  await expect(page.getByText("This channel can't be added from here.", { exact: false })).toHaveCount(0);
});

test("the channel menu opens from the keyboard and its items are readable", async ({ page }) => {
  // The trigger was a div with onClick: no keyboard, no name. And
  // text-textColor/78 generated no CSS, so the items took the body's grey
  // rgb(69, 69, 69) — about 1.9:1 against the dark panel.
  await page.goto('/launches');
  const trigger = page.getByRole('button', { name: 'Channel options' }).first();
  await trigger.focus();
  await page.keyboard.press('Enter');
  const item = page.getByText('Edit time slots', { exact: true });
  await expect(item).toBeVisible();
  // The colour as the screen gets it: Tailwind 4 writes it as oklab(), so
  // it goes through a canvas to come out as sRGB.
  const [r, g, b, a] = await item.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.fillStyle = getComputedStyle(el).color;
    ctx.fillRect(0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  });
  expect(Math.min(r, g, b)).toBeGreaterThanOrEqual(250);
  expect(a / 255).toBeGreaterThan(0.7);
});

test('tiles carry no hover hints; Instagram explains its requirements on click', async ({ page }) => {
  // The upstream "?" hints read as warnings before anyone tried to connect
  // (and Bluesky's wrongly said to turn off 2FA). What matters is said when
  // the customer picks the platform.
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Add Channel' }).click();
  const tile = page.getByText('Instagram', { exact: false }).filter({ hasText: 'with Facebook Page' });
  await tile.hover();
  await expect(page.locator('#tooltip')).toBeHidden();
  await tile.click();
  await expect(page.getByText('Before you connect Instagram')).toBeVisible();
  // The Page route sends anyone without a Page to the other tile.
  await expect(page.getByText('Pick "Instagram (no Facebook Page)" instead')).toBeVisible();
  // And it is one tap away, not a hunt for the right tile.
  await page.getByRole('button', { name: 'Instagram (no Facebook Page)', exact: true }).last().click();
  await expect(page.getByText('so no Facebook Page is needed')).toBeVisible();
  await expect(page.getByText('Pick "Instagram (no Facebook Page)" instead')).toBeHidden();
});

test('Instagram without a Facebook Page has its own checklist', async ({ page }) => {
  // Approved by Meta 2026-10-26: a customer tile, with no Page in its steps.
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Add Channel' }).click();
  await page.getByText('Instagram', { exact: false }).filter({ hasText: 'no Facebook Page' }).click();
  await expect(page.getByText('Before you connect Instagram')).toBeVisible();
  await expect(page.getByText('so no Facebook Page is needed')).toBeVisible();
  await expect(page.getByText('one Instagram account can be connected only once')).toBeVisible();
});

test.describe('connecting Instagram on a phone', () => {
  // What Safari leaves of an iPhone's screen between its two bars.
  test.use({ viewport: { width: 402, height: 660 }, hasTouch: true });

  test('the simpler way comes first, and each window says what opens next @safari', async ({ page }) => {
    const tiles = page.locator('.launches-provider-card').filter({ hasText: 'Instagram' });
    for (const [name, sentence] of [
      ['no Facebook Page', "If you don't come back to Postra after that, open Postra and tap Instagram again."],
      ['with Facebook Page', 'Facebook will open, because your Instagram is linked to a Facebook Page.'],
    ]) {
      await page.goto('/launches');
      await page.getByRole('button', { name: 'Add Channel' }).click();
      await expect(tiles).toHaveText([/no Facebook Page/, /with Facebook Page/]);
      await tiles.filter({ hasText: name }).click();
      await expect(page.getByText(sentence)).toBeInViewport({ ratio: 1 });
      // Reachable without scrolling: it was half hidden under Safari's bar.
      await expect(page.getByRole('button', { name: 'Done - continue' })).toBeInViewport({ ratio: 1 });
    }
  });
});

test('removing a time slot removes that slot, not its neighbour', async ({ page }) => {
  // The list is sorted on screen, the stored array is not (a new slot is
  // appended): the bin next to a slot added later removed another one.
  const api = await signedIn('a');
  const slots = async () => {
    const list = await (await api.get('/integrations/list')).json();
    return Object.fromEntries(
      list.integrations.map((i: { id: string; time: { time: number }[] }) => [
        i.id,
        i.time.map((s) => s.time).sort((x, y) => x - y),
      ])
    );
  };
  const before = await slots();

  await page.goto('/launches');
  await page.getByRole('button', { name: 'Channel options' }).first().click();
  await page.getByText('Edit time slots', { exact: true }).click();
  // 05:00 in London (04:00 UTC) sits mid-list on screen but is stored last:
  // the old bin removed the slot at its on-screen position in the stored
  // array — a different slot.
  await page.getByRole('combobox').nth(0).selectOption('05');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Remove 05:00' }).click();
  await page.getByRole('button', { name: 'Yes, delete it!' }).click();
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Time Table Slots')).toBeHidden();

  await expect.poll(slots).toEqual(before);
  await api.dispose();
});

test('the bot dialog says what it changes and is a single card', async ({ page }) => {
  // Discord bots only take a nickname: the dialog was titled "Change Bot
  // Picture" and sat in a second frame (a box in a box).
  await page.goto('/launches');
  await page
    .getByText('Stack Discord A', { exact: true })
    .locator('xpath=ancestor::*[.//*[@aria-label="Channel options"]][1]')
    .getByRole('button', { name: 'Channel options' })
    .click();
  await page.getByText('Change bot nickname', { exact: true }).click();
  await expect(page.getByText('Change bot nickname', { exact: true }).last()).toBeVisible();
  await expect(page.getByText('Change bot picture', { exact: true })).toHaveCount(0);
  await expect(page.locator('.animate-modalIn')).toHaveCount(0);
});

test.describe('posting times in London', () => {
  test.use({ timezoneId: 'Europe/London' });

  test('a slot added at 09:00 is stored as 09:00 London, not as UTC minutes', async ({
    page,
  }) => {
    // Stored as 480 (minutes after UTC midnight) in summer time, it showed
    // and was suggested at 08:00 after the clocks went back.
    //
    // Discord A, by name: the API specs change and then restore the slots
    // of channelOf('a') in parallel, and when this test took the first
    // channel in the list (that same one) their restore wiped the 09:00 it
    // had just saved - red only in a full run, green alone.
    const api = await signedIn('a');
    const channel = USERS.a.discord.id;
    const slots = async () =>
      (
        (await (await api.get('/integrations/list')).json()).integrations as {
          id: string;
          time: { time: number; tz?: string }[];
        }[]
      ).find((i) => i.id === channel)!.time;
    const before = await slots();
    try {
      await page.goto('/launches');
      await page
        .getByText(USERS.a.discord.name, { exact: true })
        .locator('xpath=ancestor::*[.//*[@aria-label="Channel options"]][1]')
        .getByRole('button', { name: 'Channel options' })
        .click();
      await page.getByText('Edit time slots', { exact: true }).click();
      await page.getByRole('combobox').nth(0).selectOption('09');
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Remove 09:00' })).toBeVisible();
      await page.getByRole('button', { name: 'Save Changes' }).click();
      await expect(page.getByText('Time Table Slots')).toBeHidden();

      await expect
        .poll(async () => (await slots()).filter((s) => s.tz))
        .toContainEqual({ time: 540, tz: 'Europe/London' });
    } finally {
      await api.post(`/integrations/${channel}/time`, {
        data: { time: before },
      });
      await api.dispose();
    }
  });
});

test.describe('Bluesky channel of organisation B', () => {
  test.use({ storageState: stateFile('b') });

  test('"Update credentials" opens a window with that title', async ({ page }) => {
    // The window was titled "Custom URL".
    await page.goto('/launches');
    await page.getByRole('button', { name: 'Channel options' }).first().click();
    await page.getByText('Update credentials', { exact: true }).click();
    await expect(page.getByRole('dialog').getByText('Update credentials', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog').getByText('Custom URL', { exact: true })).toHaveCount(0);
  });
});

// Adding a channel on a phone. Inside the browser of another app the
// platform asks for a password, and people who only use the platform's app
// do not know it: the dialog says where it works without one.
test.describe('on a phone, inside the Instagram app', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0.0 (iPhone15,2; iOS 18_1; en_GB; en; scale=3.00; 1179x2556; 0)',
  });

  test('Add Channel offers Safari and says where a password is reset', async ({ page }) => {
    await page.goto('/launches');
    await page.getByRole('button', { name: 'Add Channel' }).first().click();
    const help = page.getByTestId('connect-phone-help');
    await expect(help).toBeVisible();
    await expect(help).toContainText('Open Postra in Safari first');
    await expect(help).toContainText('Forgot your password?');
    await expect(help.getByRole('button', { name: 'Copy link' })).toBeVisible();
    // The box fits the phone and the platforms are still below it.
    const box = await help.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    await expect(page.getByText('Facebook Page', { exact: true })).toBeVisible();
  });
});

test('Add Channel on a computer has no phone help', async ({ page }) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Add Channel' }).click();
  await expect(page.getByText('Facebook Page', { exact: true })).toBeVisible();
  await expect(page.getByTestId('connect-phone-help')).toHaveCount(0);
});
