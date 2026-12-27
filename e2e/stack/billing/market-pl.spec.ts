import { expect, Page, test } from '@playwright/test';
import Stripe from 'stripe';
import { database, throwawayOrg } from '../helpers';

// The same Postra selling in Poland: MARKET=pl changes the currency, the
// prices and the tax, and nothing here stands in for Stripe. Needs Stripe Tax
// set up in the sandbox with a registration that covers Poland, and
// `MARKET=pl STACK_UI=1 pnpm e2e:stack:billing billing/market-pl` (README).

const sk = process.env.STRIPE_SECRET_KEY || '';
test.skip(
  process.env.MARKET !== 'pl' || !sk.startsWith('sk_test_') || !process.env.STACK_UI,
  'needs MARKET=pl, the UI layer and Stripe test-mode keys'
);
const stripe = new Stripe(sk);

test.use({
  baseURL: 'http://localhost:54000',
  browserName: 'chromium',
  viewport: { width: 1440, height: 900 },
  locale: 'en-GB',
  timezoneId: 'Europe/Warsaw',
  storageState: { cookies: [], origins: [] },
  screenshot: 'only-on-failure',
  trace: 'retain-on-failure',
});
test.describe.configure({ timeout: 5 * 60_000 });

const freeOrg = async (prisma: ReturnType<typeof database>) => {
  const free = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  await prisma.subscription.deleteMany({ where: { organizationId: free.orgId } });
  await prisma.organization.update({ where: { id: free.orgId }, data: { allowTrial: true, isTrailing: true } });
  return free;
};

const customerOf = async (prisma: ReturnType<typeof database>, id: string) =>
  (await prisma.organization.findUniqueOrThrow({ where: { id } })).paymentId ?? undefined;

const live = async (customer: string) =>
  (await stripe.subscriptions.list({ customer, status: 'all', expand: ['data.latest_invoice'] })).data[0];

const taxOf = (invoice: Stripe.Invoice) =>
  (invoice.total_taxes || []).reduce((all, tax) => all + tax.amount, 0);

// Polish groups and separates with spaces that do not break.
const zloty = (amount: string) => new RegExp(amount.replace(/ /g, '\\s').replace('.', '\\.'));

const fillCard = async (page: Page) => {
  const card = page.frameLocator('#payment-element iframe').first();
  await card.locator('input[name="number"]').fill('4242424242424242', { timeout: 60_000 });
  await card.locator('input[name="expiry"]').fill('12 / 34');
  await card.locator('input[name="cvc"]').fill('123');
  await card.locator('select[name="country"]').selectOption('PL');
  const postal = card.locator('input[name="postalCode"]');
  if (await postal.isVisible().catch(() => false)) await postal.fill('00-001');
};

const pay = async (page: Page) => {
  // The form still grows while Stripe works out the VAT, and a click that
  // lands during the move misses the box.
  const consent = page.getByRole('checkbox');
  await expect(async () => {
    await consent.check({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await page.waitForTimeout(1_000);
  await expect(consent, 'the choice stays after the form settles').toBeChecked();
  await page
    .locator('iframe[title="Stripe developer tools frame"]')
    .evaluateAll((frames) => frames.forEach((f) => ((f as HTMLElement).style.display = 'none')));
  await page.getByRole('button', { name: /Pay/ }).click();
  await page.waitForURL(/\/launches\?onboarding=true&check=/, { timeout: 90_000 });
};

test('a consumer reads 119 zł and pays it, with 23% VAT inside', async ({ page, context }) => {
  const prisma = database();
  const free = await freeOrg(prisma);
  let customer: string | undefined;
  try {
    await context.addCookies((await free.api.storageState()).cookies);
    await page.goto('/billing');
    const note = page.getByTestId('vat-note').filter({ visible: true }).first();
    await expect(note).toContainText(zloty('Prices include 23% VAT. Net price: 96,75 zł'), { timeout: 30_000 });
    await expect(page.getByText(zloty('After the trial, Starter is 119 zł / month'))).toBeVisible();
    await expect(page.locator('body')).not.toContainText('£');

    await page.getByRole('button', { name: "Pay now instead and get your plan's full limits straight away" }).click();
    await fillCard(page);
    await expect(page.getByTestId('order-vat')).toContainText(zloty('22,25 zł'), { timeout: 30_000 });
    await pay(page);

    customer = await customerOf(prisma, free.orgId);
    const subscription = await live(customer!);
    expect(subscription.status).toBe('active');
    expect(subscription.items.data[0].price).toMatchObject({ currency: 'pln', unit_amount: 11900, tax_behavior: 'inclusive' });
    const invoice = subscription.latest_invoice as Stripe.Invoice;
    expect([invoice.currency, invoice.amount_paid, taxOf(invoice)]).toEqual(['pln', 11900, 2225]);
  } finally {
    customer = customer ?? (await customerOf(prisma, free.orgId));
    if (customer) await stripe.customers.del(customer).catch(() => undefined);
    await free.remove();
    await prisma.$disconnect();
  }
});

test('a business with an EU VAT number pays 96,75 zł, and loses the price when VIES says no', async ({ page, context }) => {
  const prisma = database();
  const free = await freeOrg(prisma);
  let customer: string | undefined;
  try {
    await context.addCookies((await free.api.storageState()).cookies);
    await page.goto('/billing');
    await page.getByRole('button', { name: "Pay now instead and get your plan's full limits straight away" }).click({ timeout: 30_000 });
    const opened = page.waitForResponse(
      (r) => r.url().endsWith('/billing/embedded') && (r.request().postData() || '').includes('business')
    );
    await page.getByRole('button', { name: 'Business with an EU VAT number' }).click();
    await opened;
    await fillCard(page);

    const fields = page.frameLocator('iframe[title*="tax ID" i], iframe[src*="tax-id" i]').first();
    await fields.locator('input[name="businessName"]').fill('Stack Test Sp. z o.o.', { timeout: 30_000 });
    // Well formed, so the form takes it; the register's answer comes later.
    await fields.locator('input[name="taxId"]').fill('PL1234567890');
    await expect(page.getByTestId('order-vat')).toContainText(zloty('0,00 zł'), { timeout: 30_000 });
    await pay(page);

    customer = await customerOf(prisma, free.orgId);
    const subscription = await live(customer!);
    expect(subscription.items.data[0].price).toMatchObject({ currency: 'pln', unit_amount: 9675, tax_behavior: 'exclusive' });
    const invoice = subscription.latest_invoice as Stripe.Invoice;
    expect([invoice.currency, invoice.amount_paid, taxOf(invoice)]).toEqual(['pln', 9675, 0]);
    expect(invoice.customer_tax_ids?.[0]).toMatchObject({ type: 'eu_vat', value: 'PL1234567890' });
    expect(invoice.total_taxes?.[0]?.taxability_reason).toBe('reverse_charge');

    // Stripe's test number that VIES does not confirm. The answer takes a
    // minute or more in the sandbox.
    await stripe.customers.createTaxId(customer!, { type: 'eu_vat', value: '111111111' });
    await expect
      .poll(async () => (await live(customer!)).items.data[0].price.unit_amount, { timeout: 200_000 })
      .toBe(11900);
    await expect
      .poll(async () => (await stripe.customers.listTaxIds(customer!)).data.map((t) => t.value), { timeout: 30_000 })
      .not.toContain('111111111');
  } finally {
    customer = customer ?? (await customerOf(prisma, free.orgId));
    if (customer) await stripe.customers.del(customer).catch(() => undefined);
    await free.remove();
    await prisma.$disconnect();
  }
});

test('the trial starts without a card or an address, and the VAT is ready for its first invoice', async () => {
  const prisma = database();
  const free = await freeOrg(prisma);
  let customer: string | undefined;
  try {
    const started = await free.api.post('/billing/start-trial', { data: { billing: 'PRO', period: 'MONTHLY' } });
    expect(started.status(), await started.text()).toBeLessThan(300);
    customer = await customerOf(prisma, free.orgId);
    const trial = await live(customer!);
    expect(trial.status).toBe('trialing');
    expect(trial.automatic_tax.enabled).toBe(true);
    expect(trial.items.data[0].price).toMatchObject({ currency: 'pln', unit_amount: 18900 });

    // A number VIES confirms moves the plan to the net price.
    await stripe.customers.createTaxId(customer!, { type: 'eu_vat', value: '000000000' });
    await expect
      .poll(async () => (await live(customer!)).items.data[0].price.unit_amount, { timeout: 200_000 })
      .toBe(15366);
  } finally {
    customer = customer ?? (await customerOf(prisma, free.orgId));
    if (customer) await stripe.customers.del(customer).catch(() => undefined);
    await free.remove();
    await prisma.$disconnect();
  }
});
