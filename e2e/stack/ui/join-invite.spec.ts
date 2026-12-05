import { randomInt } from 'node:crypto';
import { expect, request as pwRequest, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// Opening an invitation link added the signed-in person at once,
// so any site could send them into its organisation, as whichever account the
// browser held. The link now asks first.
//
// The invited person is a throwaway too. It used to be the shared user B: B
// then belonged to the agency until the test removed it, and a spec running
// as B at that moment wrote into an organisation about to vanish (a
// signature create failed on its foreign key, 2026-10-07).
test.use({ storageState: { cookies: [], origins: [] } });

test('an invitation link asks before joining, and joins on "Join"', async ({ page }) => {
  const prisma = database();
  const agency = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
  const person = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
  try {
    await page.context().addCookies((await person.api.storageState()).cookies);
    const invited = await prisma.user.findFirstOrThrow({
      where: { organizations: { some: { organizationId: person.orgId } } },
    });
    const res = await agency.api.post('/settings/team', {
      data: { email: invited.email, role: 'USER', sendEmail: false },
    });
    expect(res.status(), await res.text()).toBe(201);
    const invite = new URL((await res.json()).url, 'https://x').searchParams.get('org')!;
    const isMember = () =>
      prisma.userOrganization.count({ where: { userId: invited.id, organizationId: agency.orgId } });

    await page.goto(`/?org=${encodeURIComponent(invite)}`);
    await expect(page).toHaveURL(/\/join\?org=/);
    await expect(page.getByRole('heading', { name: /Join Stack throwaway/ })).toBeVisible();
    await expect(page.getByText(invited.email)).toBeVisible();
    expect(await isMember()).toBe(0);

    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await expect(page).toHaveURL(/\/launches/);
    expect(await isMember()).toBe(1);
  } finally {
    await agency.remove();
    await person.remove();
    await prisma.$disconnect();
  }
});

test('a mailed invitation opened in another account says it was sent to another address', async ({ page }) => {
  // It said "expired, already used, or you are already a member", so the
  // person did not know to sign out; and the join went through
  // for any account the mail reached.
  const prisma = database();
  const agency = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
  const someoneElse = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
  try {
    await page.context().addCookies((await someoneElse.api.storageState()).cookies);
    const res = await agency.api.post('/settings/team', {
      data: { email: `invited-${Date.now()}@example.com`, role: 'USER', sendEmail: true },
    });
    expect(res.status(), await res.text()).toBe(201);
    const invite = new URL((await res.json()).url, 'https://x').searchParams.get('org')!;

    await page.goto(`/?org=${encodeURIComponent(invite)}`);
    await expect(page).toHaveURL(/\/join\?org=/);
    await expect(
      page.getByText(
        'This invitation was sent to a different email address. Sign out, then open the link again to accept it.'
      )
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Join', exact: true })).toHaveCount(0);

    // Refused by the server too, not only hidden on the page.
    const joined = await someoneElse.api.post('/user/join-org', { data: { org: invite } });
    expect(await joined.json()).toEqual({ id: null, reason: 'other_email' });
    expect(await prisma.userOrganization.count({ where: { organizationId: agency.orgId } })).toBe(1);
  } finally {
    await agency.remove();
    await someoneElse.remove();
    await prisma.$disconnect();
  }
});

test('a mailed invitation forwarded to someone who signs up does not take them in', async () => {
  // The join page checked the address, but signing up with the invitation
  // in the browser joined at once, at any address.
  const prisma = database();
  const agency = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
  const stranger = `forwarded-${process.pid}-${Date.now()}@example.com`;
  const api = await pwRequest.newContext({
    baseURL: BACKEND_URL,
    extraHTTPHeaders: {
      'x-forwarded-for': `198.18.${randomInt(250)}.${randomInt(250) + 1}`,
    },
  });
  try {
    const res = await agency.api.post('/settings/team', {
      data: { email: `invited-${Date.now()}@example.com`, role: 'USER', sendEmail: true },
    });
    expect(res.status(), await res.text()).toBe(201);
    const invite = new URL((await res.json()).url, 'https://x').searchParams.get('org')!;

    const registered = await api.post('/auth/register', {
      headers: { cookie: `org=${invite}` },
      data: { provider: 'LOCAL', email: stranger, password: 'Stack-tests-T-1', company: 'Stack stranger', termsAccepted: true },
    });
    expect(registered.status(), await registered.text()).toBeLessThan(300);
    // The account is made; the agency still has only its owner.
    await prisma.user.findFirstOrThrow({ where: { email: stranger } });
    expect(await prisma.userOrganization.count({ where: { organizationId: agency.orgId } })).toBe(1);
  } finally {
    await api.dispose();
    const user = await prisma.user.findFirst({ where: { email: stranger } });
    if (user) {
      const orgs = await prisma.userOrganization.findMany({ where: { userId: user.id } });
      await prisma.organization.deleteMany({ where: { id: { in: orgs.map((o) => o.organizationId) } } });
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
    await agency.remove();
    await prisma.$disconnect();
  }
});

test.describe('from an organisation without a plan', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the invitation is answered before the paywall', async ({ page }) => {
    // The layout put the plan picker in place of every page for a FREE
    // organisation, so the join page never showed and the way out of a free
    // organisation — joining a paid one — was closed.
    const prisma = database();
    const agency = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
    const free = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
    await prisma.subscription.deleteMany({ where: { organizationId: free.orgId } });
    try {
      await page.context().addCookies((await free.api.storageState()).cookies);
      const { email } = await prisma.user.findFirstOrThrow({
        where: { organizations: { some: { organizationId: free.orgId } } },
      });
      const res = await agency.api.post('/settings/team', { data: { email, role: 'USER', sendEmail: false } });
      const invite = new URL((await res.json()).url, 'https://x').searchParams.get('org')!;

      await page.goto(`/?org=${encodeURIComponent(invite)}`);
      await expect(page.getByRole('heading', { name: /Join Stack throwaway/ })).toBeVisible();
      await page.getByRole('button', { name: 'Join', exact: true }).click();
      await expect(page).toHaveURL(/\/launches/);
      expect(await prisma.userOrganization.count({ where: { organizationId: agency.orgId } })).toBe(2);
    } finally {
      await agency.remove();
      await free.remove();
      await prisma.$disconnect();
    }
  });
});

test('an invitation opened before logging in asks to join after the login', async ({ browser }) => {
  // Without a session the link only leaves a cookie; a password login read
  // nothing from it, so the person landed in their own calendar and the
  // invitation was lost.
  //
  // The login throttle counts by address (the last X-Forwarded-For entry, as
  // behind the load balancer). A browser address of its own keeps this login
  // apart from every other sign-in of the run and lets the test repeat.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      'x-forwarded-for': `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
    },
  });
  const page = await context.newPage();
  const prisma = database();
  const agency = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
  const person = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
  try {
    const invited = await prisma.user.findFirstOrThrow({
      where: { organizations: { some: { organizationId: person.orgId } } },
    });
    const res = await agency.api.post('/settings/team', {
      data: { email: invited.email, role: 'USER', sendEmail: false },
    });
    expect(res.status(), await res.text()).toBe(201);
    const invite = new URL((await res.json()).url, 'https://x').searchParams.get('org')!;

    await page.goto(`/?org=${encodeURIComponent(invite)}`);
    await expect(page).toHaveURL(/\/auth/);
    await page.getByLabel('Email').fill(invited.email);
    await page.getByLabel('Password', { exact: true }).fill('Stack-tests-T-1');
    await page.getByRole('button', { name: /^(Sign in|Log in|Login)$/ }).click();

    await expect(page).toHaveURL(/\/join\?org=/);
    await expect(page.getByRole('heading', { name: /Join Stack throwaway/ })).toBeVisible();
  } finally {
    await context.close();
    await agency.remove();
    await person.remove();
    await prisma.$disconnect();
  }
});

test('a prefetch after the login leaves the invitation for the page load', async ({ request }) => {
  // Right after the login the page reloads while Next.js
  // prefetches the links of the sign-in page. A prefetch that reached the
  // proxy first cleared the invitation cookie, and the reload landed in the
  // calendar. Next.js hides its prefetch headers from the proxy; the
  // browser's Fetch Metadata (`cors` for a prefetch, `navigate` for a page
  // load) is what the built app tells them apart by.
  const prisma = database();
  const person = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 0 });
  try {
    const auth = (await person.api.storageState()).cookies.find((c) => c.name === 'auth')!;
    const cookie = `auth=${auth.value}; org=invite-token`;

    const prefetch = await request.get('/auth/forgot', {
      headers: { cookie, 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', rsc: '1', 'next-router-prefetch': '1' },
      maxRedirects: 0,
    });
    expect(prefetch.headers()['location'] ?? '').not.toContain('/join');
    expect(prefetch.headers()['set-cookie'] ?? '').not.toMatch(/(^|\n)org=/);

    const pageLoad = await request.get('/', {
      headers: { cookie, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
      maxRedirects: 0,
    });
    expect(pageLoad.status()).toBe(307);
    expect(pageLoad.headers()['location']).toContain('/join?org=invite-token');
    expect(pageLoad.headers()['set-cookie']).toMatch(/(^|\n)org=;/);
  } finally {
    await person.remove();
    await prisma.$disconnect();
  }
});
