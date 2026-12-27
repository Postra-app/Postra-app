import { readFileSync } from 'node:fs';
import { BrowserContext, expect, Page, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';
import { totpCode, totpStep } from '../../../libraries/helpers/src/auth/totp';
import { animationsFinished } from './ui-helpers';

// axe (WCAG 2.2 A/AA) on every tab of the admin panel, as a Postra
// administrator sees it after the second step. a11y.spec.ts covers the
// screens a customer lives in; the panel had only a wiring test of its
// sidebar (admin-a11y.wiring.spec.ts) and was never run through axe.

const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const TABS = [
  '/admin/stats',
  '/admin/growth',
  '/admin/organizations',
  '/admin/subscriptions',
  '/admin/ai-usage',
  '/admin/cost-margin',
  '/admin/health',
  '/admin/errors',
  '/admin/users',
  '/admin/announcements',
  '/admin/audit',
  '/admin/channels',
  '/admin/dashboards',
  '/admin/features',
];

test.use({ storageState: { cookies: [], origins: [] } });

// A Postra administrator in this browser, past the second step
// (ADMIN_TOTP_REQUIRED on the stack).
const signInAsAdmin = async (page: Page, prisma: ReturnType<typeof database>) => {
  const staff = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  await prisma.user.update({ where: { id: staff.userId }, data: { isSuperAdmin: true } });
  const api = page.context().request;
  const login = await api.post(`${BACKEND_URL}/auth/login`, {
    data: { email: staff.email, password: staff.password, provider: 'LOCAL' },
    headers: { 'x-forwarded-for': `198.21.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
  });
  expect(login.status(), await login.text()).toBe(200);
  let setup: Awaited<ReturnType<typeof api.post>> | undefined;
  await expect
    .poll(async () => (setup = await api.post(`${BACKEND_URL}/two-factor/setup`)).status(), { timeout: 60_000 })
    .toBe(201);
  const { secret } = await setup!.json();
  const enabled = await api.post(`${BACKEND_URL}/two-factor/enable`, {
    data: { code: totpCode(secret, totpStep()) },
  });
  expect(enabled.status(), await enabled.text()).toBe(201);
  return staff;
};

// One test and one fresh page per tab. Twelve tabs with axe injected into
// each, in one page, ran Firefox in CI out of memory now and then ("Page
// crashed" in the middle of a tab, a different one each time). The
// administrator signs in once; each page starts from that session.
test.describe('every admin tab passes axe', () => {
  let session: Awaited<ReturnType<BrowserContext['storageState']>>;
  let staff: Awaited<ReturnType<typeof signInAsAdmin>>;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    staff = await signInAsAdmin(await context.newPage(), database());
    session = await context.storageState();
    await context.close();
  });

  test.afterAll(async () => {
    await staff?.remove();
  });

  for (const tab of TABS) {
    test(tab, async ({ browser }) => {
      const context = await browser.newContext({ storageState: session });
      const page = await context.newPage();
      try {
        await page.goto(tab);
        await expect(page).toHaveURL(new RegExp(`${tab}$`));
        await expect(page.getByRole('navigation', { name: 'Admin sections' })).toBeVisible();
        await page.waitForLoadState('networkidle');
        await animationsFinished(page);
        await page.evaluate(AXE);
        const violations: string[] = await page.evaluate(async () => {
          const result = await (window as any).axe.run(document, {
            runOnly: {
              type: 'tag',
              values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
            },
          });
          return result.violations
            .filter((v: any) => v.impact === 'critical' || v.impact === 'serious')
            .map((v: any) => `${v.id} ×${v.nodes.length}: ${v.nodes[0].target.join(' ')}`);
        });
        expect(violations).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});

// The panel said "ULTIMATE" where the landing page and Billing say "Business",
// and Growth showed today to today with "30d" lit.
test('the panel names plans like the rest of Postra and shows the range it charts', async ({ page }) => {
  test.setTimeout(180_000);
  const prisma = database();
  const staff = await signInAsAdmin(page, prisma);
  const business = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 15, channels: 0 });
  try {
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: business.orgId } });
    await page.goto('/admin/organizations');
    await page.getByRole('textbox', { name: 'Search organizations' }).fill(org.name);
    const row = page.getByRole('row').filter({ hasText: org.name });
    await expect(row).toContainText('Business');
    await expect(row).not.toContainText('ULTIMATE');
    await expect(row).toContainText('0 calls · 0 credits · $0.00');
    await prisma.credits.create({ data: { organizationId: business.orgId, credits: 3 } });
    await page.reload();
    await page.getByRole('textbox', { name: 'Search organizations' }).fill(org.name);
    await expect(row).toContainText('0 calls · 3 credits · $0.00');

    const iso = (days: number) => {
      const d = new Date();
      d.setDate(d.getDate() - days);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    await page.goto('/admin/growth');
    await expect(page.getByLabel('From', { exact: true })).toHaveValue(iso(30));
    await expect(page.getByLabel('To', { exact: true })).toHaveValue(iso(0));
    await page.getByRole('button', { name: '7d', exact: true }).click();
    await expect(page.getByLabel('From', { exact: true })).toHaveValue(iso(7));
  } finally {
    await business.remove();
    await staff.remove();
  }
});

// Influencers: the admin promises Pro to an address before it has an
// account, sees it waiting, and a comp given from Users carries its length.
test('a plan promised to an email shows as waiting, and a comp from Users shows its end date', async ({ page }) => {
  test.setTimeout(180_000);
  const prisma = database();
  const staff = await signInAsAdmin(page, prisma);
  const target = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  const email = `ui-creator-${process.pid}-${Date.now()}@example.com`;
  try {
    await prisma.subscription.deleteMany({ where: { organizationId: target.orgId } });

    await page.goto('/admin/subscriptions');
    const form = page.getByRole('form', { name: 'Promise a plan to an email' });
    await form.getByRole('textbox', { name: 'Email' }).fill(email);
    await form.getByRole('combobox', { name: 'Plan' }).selectOption('PRO');
    await form.getByRole('combobox', { name: 'Length' }).selectOption('6');
    await form.getByRole('combobox', { name: 'Reason' }).selectOption('influencer');
    await form.getByRole('button', { name: 'Save grant' }).click();
    const waiting = page.getByRole('row').filter({ hasText: email });
    await expect(waiting).toContainText('Pro');
    await expect(waiting).toContainText('6 mo');
    await expect(waiting).toContainText('Waiting for sign-up');
    await page.screenshot({ path: 'e2e/stack/.results/admin-comps.png', fullPage: true });

    await page.goto('/admin/users');
    // The list reloads a moment after typing (debounced search) and a reload
    // resets the row's controls, so act only on the searched list.
    const searched = page.waitForResponse(
      (r) => r.url().includes('/admin/users?') && r.url().includes(encodeURIComponent(target.email))
    );
    await page.getByRole('textbox', { name: 'Search users' }).fill(target.email);
    await searched;
    await expect(page.getByRole('row')).toHaveCount(2);
    const row = page.getByRole('row').filter({ hasText: target.email });
    await row.getByRole('combobox', { name: 'Comp a subscription' }).selectOption('PRO');
    await row.getByRole('combobox', { name: 'Length' }).selectOption('1');
    await row.getByRole('combobox', { name: 'Reason' }).selectOption('tester');
    await row.getByRole('button', { name: 'Comp', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Comp', exact: true }).click();
    await expect(row).toContainText('comp until');
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { organizationId: target.orgId } });
    expect(sub).toMatchObject({ subscriptionTier: 'PRO', compReason: 'tester' });
    expect(sub.compEndsAt).not.toBeNull();
  } finally {
    await prisma.pendingGrant.deleteMany({ where: { email } });
    await target.remove();
    await staff.remove();
  }
});

// Errors → Copy used the browser's own fetch: it asked the frontend for
// /admin/errors/<id> (no /api, no session) and always answered "Could not load
// the error to copy".
test('Errors → Copy copies the debug code', async ({ page }) => {
  test.setTimeout(180_000);
  const prisma = database();
  const staff = await signInAsAdmin(page, prisma);
  try {
    const row = {
      id: 'stack-error-1',
      message: 'Media aspect ratio is not supported',
      platform: 'instagram',
      postId: 'p1',
      createdAt: new Date().toISOString(),
      organization: { id: 'o1', name: 'Corner Cafe', users: [] },
      post: { id: 'p1' },
    };
    await page.route(/\/api\/admin\/errors(\?|$)/, (route) =>
      route.fulfill({ json: { items: [row], total: 1, page: 1, limit: 20, hasMore: false } })
    );
    await page.route('**/api/admin/errors/stack-error-1', (route) =>
      route.fulfill({ json: { ...row, body: '{"a":1}', post: { id: 'p1', content: 'x' } } })
    );
    await page.goto('/admin/errors');
    await page.getByRole('button', { name: 'Copy', exact: true }).first().click({ timeout: 30_000 });
    await expect(page.getByText('Debug code copied to clipboard')).toBeVisible();
  } finally {
    await staff.remove();
    await prisma.$disconnect();
  }
});

// Admin -> Features: whether each feature customers use works, and for a
// failing one the uses themselves, who and with what code.
test('Features lists a failing feature first and opens its failures', async ({ page }) => {
  test.setTimeout(180_000);
  const prisma = database();
  const staff = await signInAsAdmin(page, prisma);
  try {
    // Recorded straight in the table: the UI is what is under test here,
    // the recording paths have their own specs (api/feature-events.spec.ts).
    await prisma.featureEvent.createMany({
      data: [
        { feature: 'studio.export.image', outcome: 'ok', durationMs: 900, client: 'web', source: 'browser', organizationId: staff.orgId },
        { feature: 'studio.export.image', outcome: 'failed', code: 'TypeError:studio', client: 'web', source: 'browser', organizationId: staff.orgId },
      ],
    });
    await page.goto('/admin/features');
    await expect(page.getByRole('heading', { name: 'Features', level: 2 })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/features failed in this period/)).toBeVisible();

    const row = page.getByRole('button', { name: /studio\.export\.image/ });
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('TypeError:studio').last()).toBeVisible();
  } finally {
    await prisma.featureEvent.deleteMany({ where: { organizationId: staff.orgId } });
    await staff.remove();
    await prisma.$disconnect();
  }
});

// "We must see at which step people stopped connecting a channel": one row
// per attempt, with the account, the platform, the browser and the step.
test('Features shows where each attempt to connect a channel stopped', async ({ page }) => {
  test.setTimeout(180_000);
  const prisma = database();
  const staff = await signInAsAdmin(page, prisma);
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const step = { outcome: 'ok', client: 'web', organizationId: staff.orgId };
  try {
    await prisma.featureEvent.createMany({
      data: [
        // Went to Instagram from the browser inside the Instagram app and
        // never came back.
        { ...step, feature: 'channels.connect.start', provider: 'instagram', browser: 'ios:in-app-instagram', createdAt: ago(120) },
        // Pressed Cancel on TikTok.
        { ...step, feature: 'channels.connect.start', provider: 'tiktok', browser: 'android:chrome', createdAt: ago(90) },
        { ...step, feature: 'channels.connect.return', provider: 'tiktok', browser: 'android:chrome', outcome: 'rejected', code: 'access_denied', createdAt: ago(89) },
        // Connected.
        { ...step, feature: 'channels.add.open', source: 'browser', browser: 'desktop:chrome', createdAt: ago(60) },
        { ...step, feature: 'channels.connect.start', provider: 'linkedin', browser: 'desktop:chrome', createdAt: ago(59) },
        { ...step, feature: 'channels.connect.return', provider: 'linkedin', browser: 'desktop:chrome', createdAt: ago(58) },
        { ...step, feature: 'channels.connect', provider: 'linkedin', browser: 'desktop:chrome', createdAt: ago(58) },
      ],
    });
    await page.goto('/admin/features');
    const funnel = page.getByTestId('admin-connect-funnel');
    await expect(funnel.getByRole('heading', { name: 'Channel connection', level: 2 })).toBeVisible({ timeout: 30_000 });

    // Other specs connect channels at the same time: this account's rows.
    const { name } = await prisma.organization.findUniqueOrThrow({ where: { id: staff.orgId } });
    const rows = funnel.getByRole('row').filter({ hasText: name });
    const left = rows.filter({ hasText: 'instagram' });
    await expect(left).toContainText("Left on the platform's sign-in page");
    await expect(left).toContainText('2 / 6');
    await expect(left).toContainText('ios:in-app-instagram');
    const cancelled = rows.filter({ hasText: 'tiktok' });
    await expect(cancelled).toContainText('Cancelled on the platform');
    await expect(cancelled).toContainText('access_denied');
    const connected = rows.filter({ hasText: 'linkedin' });
    await expect(connected).toContainText('Channel connected');
    await expect(connected).toContainText('6 / 6');

    // An attempt older than the period is not listed.
    await funnel.getByLabel('Channel connection period').selectOption('24');
    await expect(rows.filter({ hasText: 'linkedin' })).toBeVisible();
    await prisma.featureEvent.updateMany({
      where: { organizationId: staff.orgId, provider: 'instagram' },
      data: { createdAt: ago(30 * 60) },
    });
    await funnel.getByRole('button', { name: 'Refresh' }).click();
    await expect(rows.filter({ hasText: 'instagram' })).toHaveCount(0);
  } finally {
    await prisma.featureEvent.deleteMany({ where: { organizationId: staff.orgId } });
    await staff.remove();
    await prisma.$disconnect();
  }
});

// "Will we see what somebody did after signing up?": each new account's
// first visits, screen by screen, with the screen it left from.
test('Features shows the first visit of a new account, screen by screen', async ({ page }) => {
  test.setTimeout(180_000);
  const prisma = database();
  const staff = await signInAsAdmin(page, prisma);
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
  const step = { outcome: 'ok', client: 'web', source: 'browser', browser: 'ios:safari', organizationId: staff.orgId };
  try {
    // Opened a few minutes ago.
    await prisma.organization.update({ where: { id: staff.orgId }, data: { createdAt: ago(600) } });
    await prisma.featureEvent.deleteMany({ where: { organizationId: staff.orgId } });
    await prisma.featureEvent.createMany({
      data: [
        { ...step, feature: 'page.view', code: '_billing', createdAt: ago(500) },
        { ...step, feature: 'page.view', code: '_launches', createdAt: ago(470) },
        { ...step, feature: 'channels.add.open', createdAt: ago(440) },
        { ...step, feature: 'page.left', code: '_launches', durationMs: 40_000, createdAt: ago(430) },
      ],
    });
    await page.goto('/admin/features');
    const section = page.getByTestId('admin-first-sessions');
    await expect(
      section.getByRole('heading', { name: 'New accounts, screen by screen', level: 2 })
    ).toBeVisible({ timeout: 30_000 });

    const { name } = await prisma.organization.findUniqueOrThrow({ where: { id: staff.orgId } });
    // One block per account: its name, then a line per visit.
    const account = section.locator('div.border-b').filter({ hasText: name });
    await expect(account).toContainText('/billing 30 s → /launches 40 s → channels.add.open → left');
    await expect(account).toContainText('last screen: /launches');
    await expect(account).toContainText('ios:safari');

    // An account opened before the period is not listed.
    await prisma.organization.update({
      where: { id: staff.orgId },
      data: { createdAt: ago(2 * 86_400) },
    });
    await section.getByLabel('New accounts period').selectOption('1');
    await expect(section.getByText(name)).toHaveCount(0);
  } finally {
    await prisma.featureEvent.deleteMany({ where: { organizationId: staff.orgId } });
    await staff.remove();
    await prisma.$disconnect();
  }
});

// A feature recorded on every use that never worked shows 0%, not "-" like
// a read recorded only on failure; and more failures than one page are
// reachable page by page.
test('Features shows 0% for a feature that never worked and pages through its failures', async ({ page }) => {
  test.setTimeout(180_000);
  const prisma = database();
  const staff = await signInAsAdmin(page, prisma);
  try {
    await prisma.featureEvent.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        feature: 'studio.export.carousel',
        outcome: 'failed',
        code: i === 0 ? 'OLDEST_FAILURE' : 'TypeError',
        client: 'web',
        source: 'browser',
        organizationId: staff.orgId,
        createdAt: new Date(Date.now() - (30 - i) * 60_000),
      })),
    });
    await page.goto('/admin/features');
    const row = page.getByRole('row', { name: /studio\.export\.carousel/ });
    await expect(row.getByRole('cell', { name: '0%', exact: true })).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: /studio\.export\.carousel/ }).click();
    await expect(page.getByText('1 / 2')).toBeVisible();
    await expect(page.getByText('OLDEST_FAILURE')).toHaveCount(0);
    await page.getByRole('button', { name: 'Older', exact: true }).click();
    await expect(page.getByText('2 / 2')).toBeVisible();
    await expect(page.getByText('OLDEST_FAILURE')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Older', exact: true })).toBeDisabled();
  } finally {
    await prisma.featureEvent.deleteMany({ where: { organizationId: staff.orgId } });
    await staff.remove();
    await prisma.$disconnect();
  }
});

// The number the screen is for stood last of twelve columns, past the edge of
// a laptop screen.
test('Cost & margin shows what is left of each customer without scrolling, and who to look at', async ({ page }) => {
  const prisma = database();
  await page.setViewportSize({ width: 1440, height: 900 });
  const staff = await signInAsAdmin(page, prisma);
  const shop = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  // A month of its own: the daily run and other specs write to this one.
  const month = '2024-03';
  try {
    await prisma.customerMonth.create({
      data: {
        month,
        organizationId: shop.orgId,
        kind: 'PAID',
        plan: 'STANDARD',
        incomePence: 1900,
        feePence: 73,
        paysPence: 1900,
        aiVideosUsd: 20.1,
        usdPerGbp: 1.34,
        closedAt: new Date(),
      },
    });
    await page.goto('/admin/cost-margin');
    await page.getByLabel('Month').selectOption(month);
    const row = page.getByRole('row', { name: /Stack throwaway/ });
    // £19.00 - £0.73 - $20.10 at 1.34 = £3.27; AI is 79% of the payment.
    await expect(row.getByRole('cell', { name: '£3.27' })).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole('cell', { name: '79%' })).toBeVisible();
    await expect(row.getByRole('cell', { name: 'Pays · Starter' })).toBeVisible();
    await expect(page.getByText('This month is closed')).toBeVisible();
    await animationsFinished(page);
    await page.evaluate(AXE);
    const problems = await page.evaluate(async () =>
      (await (window as any).axe.run()).violations
        .filter((v: any) => v.impact === 'critical' || v.impact === 'serious')
        .map((v: any) => v.id)
    );
    expect(problems).toEqual([]);
  } finally {
    await prisma.customerMonth.deleteMany({ where: { month } });
    await shop.remove();
    await staff.remove();
    await prisma.$disconnect();
  }
});
