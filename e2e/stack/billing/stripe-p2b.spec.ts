import { APIRequestContext, expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';
import { Connection, WorkflowClient } from '@temporalio/client';
import { database, throwawayOrg, makeAdministrator } from '../helpers';
import { pricing } from '../../../libraries/nestjs-libraries/src/database/prisma/subscriptions/pricing';

// Billing steps that need a signed-in customer: the app's own billing endpoints
// against Stripe TEST mode, the webhook delivered by `stripe listen`, state
// read back from Stripe, the database and Temporal. Run with
// `pnpm e2e:stack:billing` (see README).

const sk = process.env.STRIPE_SECRET_KEY || '';
test.skip(!sk.startsWith('sk_test_'), 'needs Stripe test-mode keys');
const stripe = new Stripe(sk);
const DAY = 86_400;

let prisma: PrismaClient;
let temporal: WorkflowClient;
const cleanup: (() => Promise<unknown>)[] = [];

test.beforeAll(async () => {
  prisma = database();
  temporal = new WorkflowClient({ connection: await Connection.connect({ address: 'localhost:57233' }) });
});
test.afterAll(async () => {
  for (const fn of cleanup.reverse()) await fn().catch(() => undefined);
  await prisma.$disconnect();
});
test.describe.configure({ mode: 'serial', timeout: 5 * 60_000 });

// What customers pay (pricing.ts), in pence: Starter was still £12 here
// after the plan went to £19.
const PRICE = {
  STANDARD: pricing.STANDARD.month_price * 100,
  PRO: pricing.PRO.month_price * 100,
  ULTIMATE: pricing.ULTIMATE.month_price * 100,
} as const;
type Tier = keyof typeof PRICE;
const CHANNELS = { STANDARD: 3, PRO: 6, ULTIMATE: 12 } as const;

// A paying organisation: throwaway org + Stripe customer on a test clock with a
// card, and an active monthly subscription the webhook has written.
const payingOrg = async (tier: Tier) => {
  const org = await throwawayOrg(prisma, { tier, totalChannels: CHANNELS[tier], channels: 0 });
  const clock = await stripe.testHelpers.testClocks.create({ frozen_time: Math.floor(Date.now() / 1000) });
  const customer = await stripe.customers.create({ test_clock: clock.id, email: `${org.orgId}@example.com` });
  const pm = await stripe.paymentMethods.attach('pm_card_visa', { customer: customer.id });
  await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: pm.id } });
  await prisma.organization.update({ where: { id: org.orgId }, data: { paymentId: customer.id, allowTrial: false } });
  cleanup.push(() => org.remove(), () => stripe.testHelpers.testClocks.del(clock.id));

  const product = await stripe.products.create({ name: `P2B ${tier}` });
  const sub = await stripe.subscriptions.create({
    customer: customer.id,
    items: [{ price_data: { currency: 'gbp', product: product.id, unit_amount: PRICE[tier], recurring: { interval: 'month' } } }],
    metadata: { service: 'gitroom', billing: tier, period: 'MONTHLY' },
  });
  await expect.poll(() => tierOf(org.orgId), { timeout: 60_000 }).toBe(tier);
  return { ...org, clock: clock.id, customer: customer.id, sub: sub.id };
};

const tierOf = async (orgId: string) =>
  (await prisma.subscription.findFirst({ where: { organizationId: orgId, deletedAt: null }, orderBy: { createdAt: 'desc' } }))
    ?.subscriptionTier ?? 'FREE';

const advance = async (clock: string, seconds: number) => {
  const c = await stripe.testHelpers.testClocks.retrieve(clock);
  await stripe.testHelpers.testClocks.advance(clock, { frozen_time: c.frozen_time + seconds });
  await expect
    .poll(async () => (await stripe.testHelpers.testClocks.retrieve(clock)).status, { timeout: 180_000, intervals: [2_000] })
    .toBe('ready');
};

const subscribe = (api: APIRequestContext, billing: Tier) =>
  api.post('/billing/subscribe', { data: { billing, period: 'MONTHLY' } });

test('#4 upgrade Starter → Pro: the amount /billing/prorate quotes is the invoice', async () => {
  const org = await payingOrg('STANDARD');
  const quote = await (await org.api.post('/billing/prorate', { data: { billing: 'PRO', period: 'MONTHLY' } })).json();
  expect(quote.price).toBeGreaterThan(0);

  expect((await subscribe(org.api, 'PRO')).status()).toBe(201);
  await expect.poll(() => tierOf(org.orgId), { timeout: 60_000 }).toBe('PRO');

  const invoices = await stripe.invoices.list({ customer: org.customer, limit: 5 });
  const proration = invoices.data.find((i) => i.billing_reason === 'subscription_update');
  expect(proration, 'proration invoice').toBeTruthy();
  expect(proration!.amount_paid / 100).toBe(quote.price);
  const subs = await stripe.subscriptions.list({ customer: org.customer, status: 'active' });
  expect(subs.data, 'still one subscription').toHaveLength(1);
});

// The quote's renewal date and "today" must be what the change does. Monthly to
// yearly starts a new cycle today; monthly Pro to yearly Starter is a lower
// plan and waits for the renewal.
test('the quote says when a change renews and whether it waits', async () => {
  const org = await payingOrg('PRO');
  const down = await (await org.api.post('/billing/prorate', { data: { billing: 'STANDARD', period: 'YEARLY' } })).json();
  const periodEnd = (await stripe.subscriptions.retrieve(org.sub)).items.data[0].current_period_end;
  expect(down).toMatchObject({ scheduled: true, price: 0, renewsOn: new Date(periodEnd * 1000).toISOString() });

  const up = await (await org.api.post('/billing/prorate', { data: { billing: 'ULTIMATE', period: 'YEARLY' } })).json();
  expect(up.scheduled).toBe(false);
  expect(up.price).toBeGreaterThan(0);
  const changed = await org.api.post('/billing/subscribe', { data: { billing: 'ULTIMATE', period: 'YEARLY' } });
  expect(changed.status(), await changed.text()).toBe(201);
  const after = await stripe.subscriptions.retrieve(org.sub);
  expect(after.items.data[0].price.recurring?.interval).toBe('year');
  expect(up.renewsOn, 'the renewal the quote named').toBe(new Date(after.items.data[0].current_period_end * 1000).toISOString());
  expect(new Date(up.renewsOn).getTime() - Date.now(), 'about a year away').toBeGreaterThan(300 * DAY * 1000);
});

test('#5 #11 downgrade Business → Starter: what switches off, and a member keeps their other organisation', async () => {
  const org = await payingOrg('ULTIMATE');
  const providers = ['facebook', 'instagram', 'linkedin', 'youtube', 'threads', 'tiktok', 'x', 'discord', 'mastodon', 'bluesky', 'telegram', 'linkedin-page'];
  for (const [i, p] of providers.entries()) {
    await prisma.integration.create({
      data: { createdAt: new Date(Date.now() - (100 - i) * 60_000), id: `p2b-${org.orgId}-${i}`, internalId: `p2b-${org.orgId}-${i}`, organizationId: org.orgId, name: `P2B ${p}`, providerIdentifier: p, type: 'social', token: 'fake', profile: p },
    });
  }
  // Four more members (Business = 5 seats); the second one also belongs to
  // another organisation, which a downgrade here must not touch.
  const other = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  cleanup.push(() => other.remove());
  const members: string[] = [];
  for (let i = 0; i < 4; i++) {
    const u = await prisma.user.create({
      data: { email: `p2b-${org.orgId}-${i}@example.com`, password: 'x', providerName: 'LOCAL', timezone: 0, activated: true, createdAt: new Date(Date.now() - (10 - i) * 60_000) },
    });
    members.push(u.id);
    cleanup.push(() => prisma.user.delete({ where: { id: u.id } }));
    await prisma.userOrganization.create({ data: { userId: u.id, organizationId: org.orgId, role: 'USER', createdAt: new Date(Date.now() - (10 - i) * 60_000) } });
  }
  await prisma.userOrganization.create({ data: { userId: members[1], organizationId: other.orgId, role: 'USER' } });

  // The downgrade took effect at once and the unused Business went to the
  // Stripe balance as a credit, lost on cancelling. The subscription terms say
  // a downgrade starts with the next billing period: Business stays until then,
  // nothing is credited.
  const changed = await subscribe(org.api, 'STANDARD');
  expect(changed.status(), await changed.text()).toBe(201);
  const periodEnd = (await stripe.subscriptions.retrieve(org.sub)).items.data[0].current_period_end;
  expect((await changed.json()).scheduled).toEqual({ billing: 'STANDARD', period: 'MONTHLY', on: new Date(periodEnd * 1000).toISOString() });
  expect(await (await org.api.get('/billing/pending-change')).json()).toEqual({ billing: 'STANDARD', period: 'MONTHLY', on: new Date(periodEnd * 1000).toISOString() });
  await new Promise((r) => setTimeout(r, 10_000));
  expect(await tierOf(org.orgId), 'Business until the period ends').toBe('ULTIMATE');
  expect(await prisma.integration.count({ where: { organizationId: org.orgId, disabled: true } }), 'nothing switched off yet').toBe(0);
  const early = (await stripe.invoices.list({ customer: org.customer, limit: 5 })).data;
  expect(early.filter((i) => i.billing_reason === 'subscription_update'), 'no proration invoice').toHaveLength(0);
  expect(((await stripe.customers.retrieve(org.customer)) as Stripe.Customer).balance, 'no credit on the balance').toBe(0);

  await advance(org.clock, 32 * DAY);
  await expect.poll(() => tierOf(org.orgId), { timeout: 120_000, intervals: [3_000] }).toBe('STANDARD');
  await expect
    .poll(async () => (await prisma.userOrganization.count({ where: { organizationId: org.orgId, disabled: false } })), { timeout: 30_000 })
    .toBe(1);
  const renewal = (await stripe.invoices.list({ customer: org.customer, limit: 1 })).data[0];
  expect(renewal.billing_reason).toBe('subscription_cycle');
  expect(renewal.amount_paid, 'the renewal is the Starter price').toBe(1900);
  expect(await (await org.api.get('/billing/pending-change')).json()).toEqual({});

  const channels = await prisma.integration.findMany({ where: { organizationId: org.orgId, deletedAt: null }, select: { providerIdentifier: true, disabled: true } });
  const active = channels.filter((c) => !c.disabled).map((c) => c.providerIdentifier);
  test.info().annotations.push({ type: 'still active on Starter', description: active.join(', ') });
  expect(active.length).toBeLessThanOrEqual(pricing.STANDARD.channel!);
  for (const p of ['x', 'discord', 'youtube']) {
    expect(active, `${p} is not a Starter platform`).not.toContain(p);
  }
  // Nine of the twelve are Starter platforms: the eight connected first stay,
  // the ninth (the LinkedIn Page) switches off.
  expect(active.sort()).toEqual(['bluesky', 'facebook', 'instagram', 'linkedin', 'mastodon', 'telegram', 'threads', 'tiktok']);
  const owner = await prisma.userOrganization.findFirst({ where: { organizationId: org.orgId, role: 'SUPERADMIN' } });
  expect(owner?.disabled, 'the owner keeps their seat').toBe(false);
  const elsewhere = await prisma.userOrganization.findFirst({ where: { userId: members[1], organizationId: other.orgId } });
  expect(elsewhere?.disabled, 'membership in the other organisation untouched').toBe(false);

});

test('a scheduled downgrade gives way to an upgrade, or to cancelling', async () => {
  const up = await payingOrg('PRO');
  expect((await subscribe(up.api, 'STANDARD')).status()).toBe(201);
  expect((await stripe.subscriptions.retrieve(up.sub)).schedule, 'downgrade scheduled').toBeTruthy();
  const upgraded = await subscribe(up.api, 'ULTIMATE');
  expect(upgraded.status(), await upgraded.text()).toBe(201);
  expect((await upgraded.json()).scheduled).toBeUndefined();
  await expect.poll(() => tierOf(up.orgId), { timeout: 60_000 }).toBe('ULTIMATE');
  const afterUp = await stripe.subscriptions.retrieve(up.sub);
  expect(afterUp.schedule, 'the scheduled Starter is dropped').toBeNull();
  expect(afterUp.items.data[0].price.unit_amount).toBe(7900);
  expect(await (await up.api.get('/billing/pending-change')).json()).toEqual({});

  const down = await payingOrg('PRO');
  expect((await subscribe(down.api, 'STANDARD')).status()).toBe(201);
  const cancelled = await down.api.post('/billing/cancel', { data: { feedback: 'Testing a cancel after a scheduled downgrade' } });
  expect(cancelled.status(), await cancelled.text()).toBe(201);
  const afterCancel = await stripe.subscriptions.retrieve(down.sub);
  expect(afterCancel.schedule, 'cancelling drops the scheduled Starter').toBeNull();
  expect(afterCancel.cancel_at_period_end).toBe(true);
  expect(afterCancel.items.data[0].price.unit_amount, 'Pro until the end').toBe(2900);
  expect(await (await down.api.get('/billing/pending-change')).json()).toEqual({});

  // Deleting the account stops the subscription at once, schedule or not.
  const gone = await payingOrg('PRO');
  expect((await subscribe(gone.api, 'STANDARD')).status()).toBe(201);
  const deleted = await gone.api.post('/user/delete', { data: { password: 'Stack-tests-T-1' } });
  expect(deleted.status(), await deleted.text()).toBe(200);
  expect((await stripe.subscriptions.retrieve(gone.sub)).status).toBe('canceled');
});

test('#6 #10 cancel → two emails → reactivate → cancel → period ends → FREE → re-purchase offers no trial', async () => {
  const org = await payingOrg('PRO');
  const since = new Date();

  const cancelled = await (await org.api.post('/billing/cancel', { data: { feedback: 'Testing the cancellation path end to end' } })).json();
  expect(cancelled.cancel_at).toBeTruthy();
  expect((await stripe.subscriptions.retrieve(org.sub)).cancel_at_period_end).toBe(true);
  await expect.poll(async () => !!(await prisma.subscription.findFirst({ where: { organizationId: org.orgId, deletedAt: null } }))?.cancelAt, { timeout: 30_000 }).toBe(true);

  const owner = await prisma.user.findFirst({ where: { organizations: { some: { organizationId: org.orgId, role: 'SUPERADMIN' } } } });
  const subjects = await emailsSince(since, org.orgId);
  expect(subjects).toContainEqual({ to: owner!.email, subject: 'Your Postra subscription is cancelled' });
  expect(subjects.some((s) => s.subject === 'Subscription Cancelled')).toBe(true);

  await org.api.post('/billing/cancel', { data: { feedback: 'Changed my mind about it, keep it' } });
  expect((await stripe.subscriptions.retrieve(org.sub)).cancel_at_period_end, 'reactivated').toBe(false);
  await org.api.post('/billing/cancel', { data: { feedback: 'Testing the cancellation path end to end' } });

  // #10: the portal opens for this customer; the invoice is GBP with no tax.
  const portal = await (await org.api.get('/billing/portal')).json();
  expect(portal.portal).toMatch(/^https:\/\/billing\.stripe\.com\//);
  const invoice = (await stripe.invoices.list({ customer: org.customer, limit: 1 })).data[0];
  expect(invoice.currency).toBe('gbp');
  expect(invoice.total_taxes?.reduce((s, t) => s + t.amount, 0) ?? 0).toBe(0);
  expect(invoice.invoice_pdf).toMatch(/^https:/);

  await advance(org.clock, 32 * DAY);
  await expect.poll(() => tierOf(org.orgId), { timeout: 120_000, intervals: [3_000] }).toBe('FREE');

  const again = await (await subscribe(org.api, 'PRO')).json();
  expect(again.url, 'back on FREE, buying again goes to checkout').toMatch(/^https:\/\/checkout\.stripe\.com\//);
  const orgRow = await prisma.organization.findUnique({ where: { id: org.orgId } });
  expect(orgRow?.allowTrial, 'one trial per organisation').toBe(false);
  const session = (await stripe.checkout.sessions.list({ customer: org.customer, limit: 1 })).data[0];
  expect(session.mode).toBe('subscription');
});

// A customer's emails go out through their organisation's `send_email_<id>`
// workflow, the ones to Postra's own inbox through `send_email_system`; every
// sendEmail is a signal carrying { to, subject }.
const emailsSince = async (since: Date, orgId: string) => {
  const out: { to: string; subject: string }[] = [];
  const events: any[] = [];
  for (const queue of [orgId, 'system']) {
    const history = await temporal.getHandle(`send_email_${queue}`).fetchHistory();
    events.push(...(history.events ?? []));
  }
  for (const e of events) {
    const sig = e.workflowExecutionSignaledEventAttributes;
    const at = e.eventTime?.seconds ? Number(e.eventTime.seconds) * 1000 : 0;
    if (!sig || sig.signalName !== 'sendEmail' || at < since.getTime() - 5_000) continue;
    const payload = sig.input?.payloads?.[0]?.data;
    if (!payload) continue;
    const { to, subject } = JSON.parse(Buffer.from(payload).toString());
    out.push({ to, subject });
  }
  return out;
};

// The admin refund path, which the live card test does not exercise. A Postra
// staff user lists the organisation's charges and refunds the paid one; a
// charge that belongs to another customer is refused even when its id is sent.
test('a superadmin refunds a paid charge; another customer\'s charge is refused', async () => {
  const org = await payingOrg('STANDARD');
  const other = await payingOrg('STANDARD');

  const staff = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  cleanup.push(() => staff.remove());
  const staffUser = await prisma.userOrganization.findFirstOrThrow({ where: { organizationId: staff.orgId } });
  await makeAdministrator(prisma, { api: staff.api, userId: staffUser.userId });
  // The auth context is cached for a short while; wait for the flag to land.
  await expect.poll(async () => (await staff.api.get('/admin/stats')).status(), { timeout: 60_000 }).toBe(200);

  const listed = await staff.api.get(`/admin/charges?organizationId=${org.orgId}`);
  expect(listed.status(), await listed.text()).toBe(200);
  const charges: { id: string; amount: number }[] = (await listed.json()).charges;
  const paid = charges.find((c) => c.amount === PRICE.STANDARD);
  expect(paid, 'the first invoice was charged').toBeTruthy();
  const foreign = (await stripe.charges.list({ customer: other.customer, limit: 1 })).data[0];

  const res = await staff.api.post('/admin/refund-charges', {
    data: { organizationId: org.orgId, chargeIds: [paid!.id, foreign.id] },
  });
  expect(res.status(), await res.text()).toBe(201);
  expect(await res.json()).toEqual({ refunded: [paid!.id], failed: [foreign.id] });

  expect((await stripe.charges.retrieve(paid!.id)).refunded).toBe(true);
  expect((await stripe.charges.retrieve(foreign.id)).refunded).toBe(false);
  const audit = await prisma.auditLog.findFirst({ where: { action: 'billing.refund', organizationId: org.orgId } });
  expect(audit, 'the refund is in the audit trail').toBeTruthy();

  // An organisation owner (not staff) cannot reach the route at all.
  expect((await org.api.post('/admin/refund-charges', { data: { organizationId: org.orgId, chargeIds: [paid!.id] } })).status()).toBe(403);
});

// D20: one Stripe account serves every B K Company business, so Postra's
// invoices carry the trading name — on a new customer and on one that existed
// before the footer did.
test('Postra customers get the "B K Company trading as Postra" invoice footer', async () => {
  const fresh = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  cleanup.push(() => fresh.remove());
  await prisma.subscription.deleteMany({ where: { organizationId: fresh.orgId } });
  expect((await subscribe(fresh.api, 'STANDARD')).status()).toBe(201);
  const created = (await prisma.organization.findUniqueOrThrow({ where: { id: fresh.orgId } })).paymentId!;
  const c1 = (await stripe.customers.retrieve(created)) as Stripe.Customer;
  expect(c1.invoice_settings.footer).toBe('B K Company trading as Postra');

  const older = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  cleanup.push(() => older.remove());
  await prisma.subscription.deleteMany({ where: { organizationId: older.orgId } });
  const legacy = await stripe.customers.create({ email: `${older.orgId}@example.com` });
  cleanup.push(() => stripe.customers.del(legacy.id));
  await prisma.organization.update({ where: { id: older.orgId }, data: { paymentId: legacy.id } });
  expect((await subscribe(older.api, 'STANDARD')).status()).toBe(201);
  const c2 = (await stripe.customers.retrieve(legacy.id)) as Stripe.Customer;
  expect(c2.invoice_settings.footer).toBe('B K Company trading as Postra');
});
