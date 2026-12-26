import { expect, Page, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';
import { totpCode, totpStep } from '../../../libraries/helpers/src/auth/totp';

// The whole path of an offer link in the browser: the admin makes it in the
// panel, the company opens it, the sign-up page says what it gives, and the
// account made there has the plan.
test.use({ storageState: { cookies: [], origins: [] } });

const signInAsAdmin = async (page: Page, prisma: ReturnType<typeof database>) => {
  const staff = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  await prisma.user.update({ where: { id: staff.userId }, data: { isSuperAdmin: true } });
  const api = page.context().request;
  const login = await api.post(`${BACKEND_URL}/auth/login`, {
    data: { email: staff.email, password: staff.password, provider: 'LOCAL' },
    headers: { 'x-forwarded-for': `198.22.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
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

test('an offer link made in the panel shows its plan on the sign-up page and gives it to the new account', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const prisma = database();
  const staff = await signInAsAdmin(page, prisma);
  const company = `Offer Agency ${process.pid}-${Date.now()}`;
  const email = `offer-ui-${process.pid}-${Date.now()}@example.com`;
  try {
    await page.goto('/admin/subscriptions');
    const form = page.getByRole('form', { name: 'Make an offer link' });
    await form.getByRole('combobox', { name: 'Plan' }).selectOption('ULTIMATE');
    await form.getByRole('combobox', { name: 'Free months' }).selectOption('3');
    await form.getByRole('combobox', { name: 'Link works for' }).selectOption('7');
    await form.getByRole('textbox', { name: 'Company' }).fill(company);
    await form.getByRole('button', { name: 'Make link' }).click();
    // The page lists the company in other tables too once it has an account.
    const offers = page.getByTestId('admin-offers');
    const row = offers.getByRole('row').filter({ hasText: company });
    await expect(row).toContainText('Business');
    await expect(row).toContainText('3 mo');
    await expect(row).toContainText('Waiting for sign-up');
    await expect(row.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('admin-offer-links.png'), fullPage: true });

    const offer = await prisma.signupOffer.findFirstOrThrow({ where: { note: company } });
    const lastDay = offer.expiresAt.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });

    // The company opens the link in its own browser.
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      locale: 'en-GB',
      extraHTTPHeaders: {
        'x-forwarded-for': `198.23.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
      },
    });
    try {
      for (const size of [
        { name: 'desktop', width: 1440, height: 900 },
        { name: 'phone', width: 390, height: 844 },
      ]) {
        const view = await visitor.newPage();
        await view.setViewportSize(size);
        await view.goto(`/auth/register?region=uk&offer=${offer.code}`);
        await expect(view.getByRole('heading', { name: '3 months of Postra Business, free' })).toBeVisible();
        await expect(view.getByTestId('register-offer-note')).toHaveText(
          `No card needed. This offer ends on ${lastDay}.`
        );
        await expect(view.getByTestId('register-trial-note')).toHaveCount(0);
        // Nothing runs past the screen at phone width.
        expect(await view.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await view.screenshot({ path: testInfo.outputPath(`register-offer-${size.name}.png`), fullPage: true });
        if (size.name === 'phone') {
          await view.getByPlaceholder('Email Address').fill(email);
          await view.getByPlaceholder('Password', { exact: true }).fill('Stack-offer-UI-1');
          await view.getByPlaceholder('Company (optional)').fill(company);
          await view.getByRole('checkbox').first().check();
          const sent = view.waitForResponse((r) => r.url().includes('/auth/register') && r.request().method() === 'POST');
          await view.getByRole('button', { name: 'Create Account' }).click();
          expect((await sent).status()).toBeLessThan(300);
        }
        await view.close();
      }

      await expect
        .poll(
          async () =>
            (
              await prisma.userOrganization.findFirst({
                where: { user: { email } },
                include: { organization: { include: { subscription: true } } },
              })
            )?.organization.subscription?.subscriptionTier,
          { timeout: 30_000 }
        )
        .toBe('ULTIMATE');

      // The link is spent: opened again by someone not signed in, the same
      // address says so and offers the trial.
      await visitor.clearCookies();
      const after = await visitor.newPage();
      await after.goto(`/auth/register?region=uk&offer=${offer.code}`);
      await expect(after.getByTestId('register-offer-ended')).toHaveText(
        'This offer has ended. You can still try Postra free for 5 days, no card needed.'
      );
      await after.screenshot({ path: testInfo.outputPath('register-offer-ended.png'), fullPage: true });
    } finally {
      await visitor.close();
    }

    await page.reload();
    await expect(row).toContainText('Used');
    await expect(row.getByRole('button', { name: 'Copy link' })).toHaveCount(0);
  } finally {
    const user = await prisma.user.findFirst({ where: { email } });
    if (user) {
      const orgs = await prisma.userOrganization.findMany({ where: { userId: user.id } });
      await prisma.organization.deleteMany({ where: { id: { in: orgs.map((o) => o.organizationId) } } });
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
    await prisma.signupOffer.deleteMany({ where: { note: company } });
    await staff.remove();
    await prisma.$disconnect();
  }
});
