import { expect, Page, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';
import { totpCode, totpStep } from '../../../libraries/helpers/src/auth/totp';

// Add Channel showed every customer the grey "Soon" tiles (Lemmy, LinkedIn
// Page...), which read as a promise. Customers now see only the platforms
// they can connect; a super admin sees every tile. Google Business Profile
// and Dev.to are offered from Pro.
test.use({ storageState: { cookies: [], origins: [] } });

type Who = Awaited<ReturnType<typeof throwawayOrg>>;

const signIn = async (page: Page, who: Who) => {
  const login = await page.context().request.post(`${BACKEND_URL}/auth/login`, {
    data: { email: who.email, password: who.password, provider: 'LOCAL' },
    headers: {
      'x-forwarded-for': `198.22.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
    },
  });
  expect(login.status(), await login.text()).toBe(200);
};

const openPicker = async (page: Page) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Add Channel' }).first().click();
  const tile = (name: string) => page.locator('.launches-provider-card', { hasText: name });
  await expect(tile('Bluesky')).toBeVisible();
  return tile;
};

test('a customer sees only the platforms on offer, no "Soon" tile', async ({ page }) => {
  const prisma = database();
  const customer = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 1 });
  try {
    await signIn(page, customer);
    const tile = await openPicker(page);
    await expect(page.getByText('1 of 6 social accounts connected · Pro', { exact: true })).toBeVisible();
    await expect(tile('Soon')).toHaveCount(0);
    await expect(tile('Lemmy')).toHaveCount(0);
    // LinkedIn Page is on every plan: on Pro it connects with no upgrade.
    await expect(tile('LinkedIn Page')).not.toContainText('Business');
    // On Pro: connectable, not a preview.
    await expect(tile('Google Business Profile')).toBeVisible();
    await expect(tile('Google Business Profile')).not.toContainText('Preview');
    // Dev.to too: on Pro its tile opens the API key form.
    await expect(tile('Dev.to')).toBeVisible();
    await expect(tile('Dev.to')).not.toContainText('Preview');
    await expect(tile('Dev.to')).not.toContainText('Soon');
    await expect(tile('Dev.to')).not.toContainText('Business');
    // A working platform outside Pro stays, locked behind the upgrade.
    await expect(tile('WordPress')).toContainText('Business');
    await tile('Dev.to').click();
    await expect(page.getByRole('textbox', { name: 'API Key' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  } finally {
    await customer.remove();
    await prisma.$disconnect();
  }
});

test('on Starter, Google Business Profile and Dev.to show behind the Pro upgrade', async ({ page }) => {
  const prisma = database();
  const reviewer = await throwawayOrg(prisma, {
    tier: 'STANDARD',
    totalChannels: 3,
    channels: 0,
    // Its own id (stack.env): api/plan-limits.spec runs alongside with
    // stack-preview-org, and two organisations cannot share an id.
    id: 'stack-preview-org-ui',
  });
  try {
    await signIn(page, reviewer);
    const tile = await openPicker(page);
    await expect(tile('Google Business Profile')).toContainText('Pro');
    await expect(tile('Dev.to')).toContainText('Pro');
    await expect(tile('Soon')).toHaveCount(0);
    await expect(tile('Lemmy')).toHaveCount(0);
    // LinkedIn Page is on Starter, like the personal profile, with no badge.
    await expect(tile('LinkedIn Page')).not.toContainText('Business');
    await expect(tile('LinkedIn Page')).not.toContainText('Early access');
  } finally {
    await reviewer.remove();
    await prisma.$disconnect();
  }
});

test('a super admin sees every tile, "Soon" ones included', async ({ page }) => {
  test.setTimeout(120_000);
  const prisma = database();
  const staff = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    await prisma.user.update({ where: { id: staff.userId }, data: { isSuperAdmin: true } });
    await signIn(page, staff);
    // The flag counts only past the second step (ADMIN_TOTP_REQUIRED).
    const api = page.context().request;
    let setup: Awaited<ReturnType<typeof api.post>> | undefined;
    await expect
      .poll(async () => (setup = await api.post(`${BACKEND_URL}/two-factor/setup`)).status(), {
        timeout: 60_000,
      })
      .toBe(201);
    const { secret } = await setup!.json();
    const enabled = await api.post(`${BACKEND_URL}/two-factor/enable`, {
      data: { code: totpCode(secret, totpStep()) },
    });
    expect(enabled.status(), await enabled.text()).toBe(201);

    const tile = await openPicker(page);
    await expect(tile('Lemmy')).toContainText('Soon');
    await expect(tile('LinkedIn Page')).not.toContainText('Early access');
    await expect(tile('LinkedIn Page')).not.toContainText('Soon');
    await expect(tile('Google Business Profile')).not.toContainText('Soon');
    await expect(tile('Dev.to')).not.toContainText('Soon');
  } finally {
    await staff.remove();
    await prisma.$disconnect();
  }
});

// The window opens only after /integrations answers, so both presses of a
// double click landed on the button and opened two windows, one on top of
// the other; a click on the backdrop then closed only the top one.
test('a double click on Add Channel opens one window', async ({ page }) => {
  const prisma = database();
  const customer = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    await signIn(page, customer);
    await page.route('**/api/integrations', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.continue();
    });
    await page.goto('/launches');
    await page.getByRole('button', { name: 'Add Channel' }).first().dblclick();
    const picker = page.getByRole('dialog').filter({ has: page.locator('.launches-provider-card') });
    await expect(picker.first()).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(picker).toHaveCount(1);
    // The button opens it again once the first window is closed.
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await page.getByRole('button', { name: 'Add Channel' }).first().click();
    await expect(picker).toHaveCount(1);
  } finally {
    await customer.remove();
    await prisma.$disconnect();
  }
});

// An account on any other server than mastodon.social could not be connected.
test('Mastodon asks which server the account is on', async ({ page }) => {
  const prisma = database();
  const customer = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    await signIn(page, customer);
    const tile = await openPicker(page);
    await tile('Mastodon').click();
    const server = page.getByRole('textbox', { name: /Your Mastodon server/ });
    await expect(server).toHaveValue('localhost:58080');

    // Not a public server: said in the window, which stays open to correct it.
    await server.fill('localhost');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText('Could not connect to the platform')).toBeVisible();
    await expect(server).toHaveValue('localhost');

    await server.fill('localhost:58080');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.waitForURL(/localhost:58080\/oauth\/authorize/);
  } finally {
    await customer.remove();
    await prisma.$disconnect();
  }
});
