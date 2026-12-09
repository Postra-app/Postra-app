const retrieveSubscription = jest.fn();
const listSubscriptions = jest.fn();
const updateSubscription = jest.fn();
const listMethods = jest.fn();
const updateCustomer = jest.fn();
const retrieveCustomer = jest.fn();
const createPortal = jest.fn();
const listConfigurations = jest.fn();
const createPreview = jest.fn();

jest.mock('stripe', () => {
  const actual = jest.requireActual('stripe');
  const mock: any = jest.fn().mockImplementation(() => ({
    subscriptions: { retrieve: retrieveSubscription, list: listSubscriptions, update: updateSubscription },
    paymentMethods: { list: listMethods },
    customers: { update: updateCustomer, retrieve: retrieveCustomer },
    invoices: { createPreview },
    billingPortal: { sessions: { create: createPortal }, configurations: { list: listConfigurations } },
  }));
  mock.errors = actual.errors ?? actual.default?.errors;
  return mock;
});

// Importing these for real drags in integration.manager → nostr-tools (ESM).
jest.mock('@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service', () => ({ SubscriptionService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/organizations/organization.service', () => ({ OrganizationService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/users/users.service', () => ({ UsersService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/notifications/notification.service', () => ({ NotificationService: class {} }));

import { StripeService } from '@gitroom/nestjs-libraries/services/stripe.service';

// A trial without a card got one on the portal's "add a card" page, twice,
// and the card stayed attached to the customer without becoming anyone's
// default: the trial bar kept asking for a card and Stripe would have
// cancelled the trial at its end. The newest attached card is made the
// customer's default for invoices.
const TRIAL_END = Date.UTC(2026, 11, 10, 7, 29) / 1000;
let n = 0;
// Each test its own customer: the throttle key outlives a test.
const STARTED = 15;
const trial = (over: Record<string, unknown> = {}) => ({
  id: 'sub_1',
  created: STARTED,
  status: 'trialing',
  trial_end: TRIAL_END,
  cancel_at_period_end: false,
  cancel_at: null,
  default_payment_method: null,
  default_source: null,
  customer: { id: customer, invoice_settings: { default_payment_method: null }, default_source: null },
  metadata: { service: 'gitroom', billing: 'STANDARD', period: 'MONTHLY' },
  items: { data: [{ quantity: 1, price: { id: 'price_1', unit_amount: 1900, currency: 'gbp', recurring: { interval: 'month' }, product: { id: 'prod_1', metadata: { tier: 'STANDARD' } } } }] },
  ...over,
});
let customer = '';
const twoCards = { data: [{ id: 'pm_old', created: 10, card: { last4: '1111' } }, { id: 'pm_new', created: 20, card: { last4: '5290' } }] };

const build = () => {
  const organizationService = { getOrgByCustomerId: jest.fn().mockResolvedValue({ id: 'org-1' }) };
  const notificationService = { inAppNotification: jest.fn().mockResolvedValue(undefined) };
  const service = new StripeService({} as any, organizationService as any, {} as any, notificationService as any);
  return { service, notificationService };
};

beforeEach(() => {
  jest.clearAllMocks();
  customer = `cus_adopt_${Date.now()}_${++n}`;
  createPortal.mockResolvedValue({ url: 'https://billing.example.test/p' });
  listConfigurations.mockResolvedValue({ data: [] });
  updateCustomer.mockResolvedValue({});
  listMethods.mockResolvedValue({ data: [] });
});

describe('a card added during a trial that did not become the default', () => {
  it('the trial bar makes the newest attached card the default and reports a card', async () => {
    listSubscriptions.mockResolvedValue({ data: [trial()] });
    listMethods.mockResolvedValue(twoCards);
    const { service } = build();

    const status = await service.trialStatus(customer);

    expect(listMethods).toHaveBeenCalledWith({ customer, type: 'card', limit: 100 });
    expect(updateCustomer).toHaveBeenCalledWith(customer, { invoice_settings: { default_payment_method: 'pm_new' } });
    expect(status).toEqual({ endsAt: TRIAL_END * 1000, hasCard: true, cancelled: false });
  });

  it('a trial with no card at all still has none', async () => {
    listSubscriptions.mockResolvedValue({ data: [trial()] });
    const { service } = build();

    expect((await service.trialStatus(customer))?.hasCard).toBe(false);
    expect(updateCustomer).not.toHaveBeenCalled();
  });

  it('a trial that has a default card is not looked at again', async () => {
    listSubscriptions.mockResolvedValue({
      data: [trial({ customer: { id: customer, invoice_settings: { default_payment_method: 'pm_1' } } })],
    });
    const { service } = build();

    expect((await service.trialStatus(customer))?.hasCard).toBe(true);
    expect(listMethods).not.toHaveBeenCalled();
  });

  it('the trial bar looks for a card once in a while, not on every page', async () => {
    const same = trial();
    listSubscriptions.mockResolvedValue({ data: [same] });
    const { service } = build();

    await service.trialStatus(customer);
    await service.trialStatus(customer);

    expect(listMethods).toHaveBeenCalledTimes(1);
  });

  it('a card left from before the trial is not taken for it', async () => {
    listSubscriptions.mockResolvedValue({ data: [trial()] });
    listMethods.mockResolvedValue({ data: [twoCards.data[0]] });
    const { service } = build();

    expect((await service.trialStatus(customer))?.hasCard).toBe(false);
    expect(updateCustomer).not.toHaveBeenCalled();
  });

  it('after a visit to the portal the trial bar looks again at once', async () => {
    listSubscriptions.mockResolvedValue({ data: [trial()] });
    const { service } = build();

    expect((await service.trialStatus(customer))?.hasCard).toBe(false);
    await service.createBillingPortalLink(customer, 'card');
    listMethods.mockResolvedValue(twoCards);

    expect((await service.trialStatus(customer))?.hasCard).toBe(true);
    expect(listMethods).toHaveBeenCalledTimes(2);
  });

  it('a Stripe error while looking leaves the answer "no card"', async () => {
    listSubscriptions.mockResolvedValue({ data: [trial()] });
    listMethods.mockRejectedValue(new Error('stripe down'));
    const { service } = build();

    expect((await service.trialStatus(customer))?.hasCard).toBe(false);
  });

  it('"End the trial now" charges the adopted card instead of asking for one', async () => {
    const current = trial();
    listSubscriptions.mockResolvedValue({ data: [current] });
    listMethods.mockResolvedValue(twoCards);
    updateSubscription.mockResolvedValue({ status: 'active' });
    const { service } = build();

    const result = await service.finishTrial(customer);

    expect(updateCustomer).toHaveBeenCalledWith(customer, { invoice_settings: { default_payment_method: 'pm_new' } });
    expect(updateSubscription).toHaveBeenCalledWith(current.id, { trial_end: 'now', expand: ['latest_invoice'] });
    expect(result).toEqual({ finish: true });
  });

  it('the trial reminder names the adopted card instead of asking for one', async () => {
    const frontend = process.env.FRONTEND_URL;
    process.env.FRONTEND_URL = 'https://app.example.test';
    retrieveSubscription.mockResolvedValue(trial());
    listMethods.mockResolvedValue(twoCards);
    retrieveCustomer.mockResolvedValue({ id: customer, invoice_settings: { default_payment_method: { id: 'pm_new', card: { last4: '5290' } } } });
    createPreview.mockResolvedValue({ amount_due: 1900 });
    const { service, notificationService } = build();

    await service.trialWillEnd({ id: 'evt_1', type: 'customer.subscription.trial_will_end', data: { object: { id: 'sub_1', customer } } } as any);

    process.env.FRONTEND_URL = frontend;
    expect(updateCustomer).toHaveBeenCalledWith(customer, { invoice_settings: { default_payment_method: 'pm_new' } });
    const text = notificationService.inAppNotification.mock.calls[0][2];
    expect(text).toContain('your card ending 5290 will be charged £19 a month');
    expect(text).not.toContain('add a card');
  });
});
