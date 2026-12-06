const createSubscription = jest.fn();
const createSession = jest.fn().mockResolvedValue({ client_secret: 'cs_secret', url: 'https://checkout.example' });
const searchCustomers = jest.fn();
const updateCustomer = jest.fn().mockResolvedValue({});
const listPrices = jest.fn();
const retrieveSubscription = jest.fn();
const listSubscriptions = jest.fn();
const updateSubscription = jest.fn().mockResolvedValue({});
const cancelSubscription = jest.fn().mockResolvedValue({});
const listMethods = jest.fn();
const createIntent = jest.fn();
const retrieveCustomer = jest.fn();
const createPreview = jest.fn();
const listInvoices = jest.fn().mockResolvedValue({ data: [] });
const createPortal = jest.fn().mockResolvedValue({ url: 'https://billing.stripe.com/p/x' });
const listPortalConfigurations = jest.fn();
const createPortalConfiguration = jest.fn();

jest.mock('stripe', () => {
  const actual = jest.requireActual('stripe');
  const mock: any = jest.fn().mockImplementation(() => ({
    checkout: { sessions: { create: createSession } },
    customers: { search: searchCustomers, update: updateCustomer, retrieve: retrieveCustomer },
    prices: { list: listPrices, create: jest.fn().mockResolvedValue({ id: 'price_new' }) },
    subscriptions: {
      create: createSubscription,
      retrieve: retrieveSubscription,
      list: listSubscriptions,
      update: updateSubscription,
      cancel: cancelSubscription,
    },
    paymentMethods: { list: listMethods },
    paymentIntents: { create: createIntent, cancel: jest.fn() },
    billingPortal: {
      sessions: { create: createPortal },
      configurations: { list: listPortalConfigurations, create: createPortalConfiguration },
    },
    invoices: { createPreview, list: (...a: unknown[]) => listInvoices(...a) },
  }));
  mock.errors = actual.errors ?? actual.default?.errors;
  return mock;
});

// Importing these for real drags in integration.manager → nostr-tools (ESM).
jest.mock('@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service', () => ({ SubscriptionService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/organizations/organization.service', () => ({ OrganizationService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/users/users.service', () => ({ UsersService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/notifications/notification.service', () => ({ NotificationService: class {} }));
jest.mock('@gitroom/nestjs-libraries/track/track.service', () => ({ TrackService: class {} }));

import { HttpException } from '@nestjs/common';
import { StripeService } from '@gitroom/nestjs-libraries/services/stripe.service';
import { trialEmailKey } from '@gitroom/nestjs-libraries/services/trial-identity';
import { TRIAL_DAYS } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

// The free trial starts without a card (sign-ups stopped at the card form). One click on the plan
// screen creates a trialing subscription with no payment method; Stripe
// cancels it at the end unless a card was added. One trial per email.
const body = { billing: 'STANDARD', period: 'MONTHLY' } as any;
let n = 0;
let mail = '';

const build = (allowTrial = true) => {
  const organizationService = {
    getOrgById: jest.fn().mockResolvedValue({ id: 'org-1', paymentId: 'cus_new', allowTrial }),
    getOrgByCustomerId: jest.fn().mockResolvedValue({ id: 'org-1', allowTrial }),
    endTrialOffer: jest.fn().mockResolvedValue({}),
  };
  const userService = { getUserById: jest.fn().mockResolvedValue({ id: 'user-1', email: mail }) };
  const subscriptionService = {
    getSubscription: jest.fn().mockResolvedValue(null),
    createOrUpdateSubscription: jest.fn().mockResolvedValue({}),
  };
  const notificationService = { inAppNotification: jest.fn().mockResolvedValue(undefined) };
  const service = new StripeService(subscriptionService as any, organizationService as any, userService as any, {} as any, notificationService as any);
  jest.spyOn(service as any, 'createOrGetCustomer').mockResolvedValue('cus_new');
  jest.spyOn(service as any, 'listSubscriptions').mockResolvedValue([]);
  jest.spyOn(service as any, 'findOrCreateProduct').mockResolvedValue({ id: 'prod_1' });
  jest.spyOn(service as any, 'findAutoApplyPromotionCode').mockResolvedValue(null);
  return { service, organizationService, subscriptionService, notificationService };
};

beforeEach(() => {
  jest.clearAllMocks();
  // Each test its own address: the Redis reservation outlives a test.
  mail = `trial.start.${Date.now()}.${++n}@example.com`;
  listPrices.mockResolvedValue({ data: [{ id: 'price_1', currency: 'gbp', unit_amount: 1900, recurring: { interval: 'month' } }] });
  searchCustomers.mockResolvedValue({ data: [] });
  // No portal configuration unless a test gives one: the default portal.
  listPortalConfigurations.mockRejectedValue(new Error('no configurations in this test'));
  createSubscription.mockResolvedValue({ id: 'sub_new', status: 'trialing' });
});

describe('starting the trial', () => {
  it('creates a 5-day trialing subscription with no card, cancelled at the end without one', async () => {
    const { service } = build();

    const result = await service.startTrial('track', 'org-1', 'user-1', body, true);

    expect(TRIAL_DAYS).toBe(5);
    expect(createSession).not.toHaveBeenCalled();
    const [params] = createSubscription.mock.calls[0];
    expect(params.customer).toBe('cus_new');
    expect(params.items).toEqual([{ price: 'price_1', quantity: 1 }]);
    expect(params.trial_period_days).toBe(5);
    expect(params.trial_settings).toEqual({ end_behavior: { missing_payment_method: 'cancel' } });
    expect(params.payment_settings).toEqual({ save_default_payment_method: 'on_subscription' });
    expect(params).not.toHaveProperty('default_payment_method');
    expect(params.metadata).toEqual(
      expect.objectContaining({ service: 'gitroom', billing: 'STANDARD', period: 'MONTHLY', userId: 'user-1', ud: 'track', trial_no_card: '1' })
    );
    // The page waits on /billing/check/<id>, as after a checkout.
    expect(result).toEqual({ id: params.metadata.uniqueId });
    // The email is marked at once, not only when the webhook comes.
    expect(updateCustomer).toHaveBeenCalledWith('cus_new', { metadata: { trial_email: trialEmailKey(mail) } });
  });

  it('a second click while the first is starting gets no second trial', async () => {
    let release: (v: unknown) => void = () => undefined;
    createSubscription.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const { service } = build();
    const org = `org-lock-${Date.now()}`;

    const first = service.startTrial('track', org, 'user-1', body, true);
    await new Promise((r) => setTimeout(r, 50));
    await expect(service.startTrial('track', org, 'user-1', body, true)).rejects.toMatchObject({ status: 409 });
    release({ id: 'sub_new', status: 'trialing' });
    await first;

    expect(createSubscription).toHaveBeenCalledTimes(1);
  });

  it('mails the trial, its end and its limits, and how to keep the plan', async () => {
    process.env.FRONTEND_URL = 'https://app.example';
    // 1 December 2026, 15:00 UTC.
    createSubscription.mockResolvedValue({ id: 'sub_new', status: 'trialing', trial_end: Date.UTC(2026, 11, 1, 15) / 1000 });
    const { service, notificationService } = build();

    await service.startTrial('track', 'org-1', 'user-1', { billing: 'PRO', period: 'MONTHLY' } as any, true);

    expect(notificationService.inAppNotification).toHaveBeenCalledWith(
      'org-1',
      'Your Postra free trial has started',
      'Your 5-day free trial of Postra Pro has started and ends on 1 December. It includes 2 channels, 15 posts, 10 AI images, 1 AI video, 50 questions to the AI assistant and 100 AI actions a day for writing and editing; your plan\'s full limits start with your first payment. AI tools (images and captions) unlock one hour after you sign up. To keep your plan after the trial, add a card in Billing: https://app.example/billing. Without a card, nothing is charged when the trial ends.',
      true,
      false,
      'info'
    );
  });

  // The subscription exists once Stripe made it: a failed write of the mark
  // on the customer is not an error for the customer (the webhook writes the
  // same mark, and Stripe retries it).
  it('a trial that started is answered as started, even when the email mark could not be written', async () => {
    updateCustomer.mockRejectedValueOnce(new Error('Stripe is slow'));
    const { service } = build();

    const result = await service.startTrial('track', 'org-1', 'user-1', body, true);

    expect(result.id).toBeTruthy();
    expect(createSubscription).toHaveBeenCalledTimes(1);
  });

  it('an email that already had a trial gets none, and the offer ends', async () => {
    searchCustomers.mockResolvedValue({ data: [{ id: 'cus_old' }] });
    const { service, organizationService } = build();

    await expect(service.startTrial('track', 'org-1', 'user-1', body, true)).rejects.toMatchObject({ status: 409 });

    expect(searchCustomers).toHaveBeenCalledWith(expect.objectContaining({ query: `metadata['trial_email']:'${trialEmailKey(mail)}'` }));
    expect(createSubscription).not.toHaveBeenCalled();
    expect(organizationService.endTrialOffer).toHaveBeenCalledWith('org-1');
  });

  it('an organisation whose offer ended gets no trial', async () => {
    const { service } = build(false);

    await expect(service.startTrial('track', 'org-1', 'user-1', body, false)).rejects.toBeInstanceOf(HttpException);

    expect(createSubscription).not.toHaveBeenCalled();
  });

  it('an organisation that already has a subscription gets no second one', async () => {
    const { service } = build();
    (service as any).listSubscriptions.mockResolvedValue([{ id: 'sub_old', status: 'trialing' }]);

    await expect(service.startTrial('track', 'org-1', 'user-1', body, true)).rejects.toMatchObject({ status: 409 });

    expect(createSubscription).not.toHaveBeenCalled();
  });

  it('a failed create gives the email back, so the trial can be started again', async () => {
    createSubscription.mockRejectedValueOnce(new Error('Stripe is down'));
    const { service } = build();

    await expect(service.startTrial('track', 'org-1', 'user-1', body, true)).rejects.toThrow('Stripe is down');
    createSubscription.mockResolvedValue({ id: 'sub_new', status: 'trialing' });
    await service.startTrial('track', 'org-1', 'user-1', body, true);

    expect(createSubscription).toHaveBeenCalledTimes(2);
  });
});

describe('the checkout pays at once', () => {
  it.each([
    ['embedded', (s: StripeService) => s.embedded('track', 'org-1', 'user-1', body)],
    ['hosted', (s: StripeService) => s.subscribe('track', 'org-1', 'user-1', body)],
  ])('%s checkout has no trial, even while the trial is offered', async (_name, checkout) => {
    const { service } = build();

    const result: any = await checkout(service);

    const params = createSession.mock.calls[0][0];
    expect(params.subscription_data.trial_period_days).toBeUndefined();
    expect(params.allowed_payment_method_types).toBeUndefined();
    if ('trial' in result) {
      expect(result.trial).toBe(false);
    }
  });
});

describe('the webhook of a trial without a card', () => {
  const trialing = {
    id: 'sub_new',
    customer: 'cus_new',
    status: 'trialing',
    cancel_at: null,
    created: 1,
    metadata: { billing: 'STANDARD', period: 'MONTHLY', uniqueId: 'u1', userId: 'user-1', trial_no_card: '1' },
  };
  const event = { id: 'evt_1', type: 'customer.subscription.created', data: { object: trialing } } as any;

  beforeEach(() => {
    retrieveSubscription.mockResolvedValue(trialing);
    listSubscriptions.mockResolvedValue({ data: [] });
    listMethods.mockResolvedValue({ data: [] });
  });

  it('starts the trial without a card fingerprint or a £1 card check, and marks the email', async () => {
    const { service, subscriptionService } = build();

    await service.createSubscription(event);

    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(createIntent).not.toHaveBeenCalled();
    expect(updateCustomer).toHaveBeenCalledWith('cus_new', { metadata: { trial_email: trialEmailKey(mail) } });
    expect(subscriptionService.createOrUpdateSubscription).toHaveBeenCalled();
    expect(subscriptionService.createOrUpdateSubscription.mock.calls[0][0]).toBe(true);
  });

  it('still cancels it when the email had a trial on another customer', async () => {
    searchCustomers.mockResolvedValue({ data: [{ id: 'cus_old' }] });
    const { service, subscriptionService } = build();

    const result = await service.createSubscription(event);

    expect(cancelSubscription).toHaveBeenCalledWith('sub_new');
    expect(subscriptionService.createOrUpdateSubscription).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, skipped: 'trial email used before' });
  });

  it('a card trial from before still needs its card fingerprint', async () => {
    retrieveSubscription.mockResolvedValue({ ...trialing, metadata: { ...trialing.metadata, trial_no_card: undefined } });
    const { service, subscriptionService } = build();

    const result = await service.createSubscription(event);

    expect(result).toEqual({ ok: true, skipped: 'trial without a card fingerprint' });
    expect(subscriptionService.createOrUpdateSubscription).not.toHaveBeenCalled();
  });
});

describe('ending the trial early', () => {
  it('without a card asks for one first: Stripe would cancel the trial instead of charging', async () => {
    listSubscriptions.mockResolvedValue({ data: [{ id: 'sub_new', status: 'trialing', default_payment_method: null }] });
    retrieveCustomer.mockResolvedValue({ id: 'cus_new', invoice_settings: { default_payment_method: null } });
    const { service } = build();

    expect(await service.finishTrial('cus_new')).toEqual({ finish: false, reason: 'no-card' });
    expect(updateSubscription).not.toHaveBeenCalled();
  });

  it('with a card on the customer charges it, as before', async () => {
    listSubscriptions.mockResolvedValue({ data: [{ id: 'sub_new', status: 'trialing', default_payment_method: null }] });
    retrieveCustomer.mockResolvedValue({ id: 'cus_new', invoice_settings: { default_payment_method: 'pm_1' } });
    updateSubscription.mockResolvedValueOnce({ status: 'active' });
    const { service } = build();

    expect(await service.finishTrial('cus_new')).toEqual({ finish: true });
    expect(updateSubscription).toHaveBeenCalledWith('sub_new', expect.objectContaining({ trial_end: 'now' }));
  });

  // A trial the customer cancelled still offered "End the trial now", which
  // charged a month of a plan that then ended anyway. It is refused until the
  // customer turns the plan back on.
  it.each([
    ['at the end of the trial', { cancel_at_period_end: true }],
    ['on a date', { cancel_at: 1_800_000_000 }],
  ])('a trial set to cancel %s is not ended or charged', async (_when, cancel) => {
    listSubscriptions.mockResolvedValue({
      data: [{ id: 'sub_new', status: 'trialing', default_payment_method: 'pm_1', ...cancel }],
    });
    retrieveCustomer.mockResolvedValue({ id: 'cus_new', invoice_settings: { default_payment_method: 'pm_1' } });
    const { service } = build();

    expect(await service.finishTrial('cus_new')).toEqual({ finish: false, reason: 'cancelled' });
    expect(updateSubscription).not.toHaveBeenCalled();
  });
});

// A card added in the trial keeps the plan: Stripe's portal opens straight on
// its "add a payment method" page, and the card becomes the customer's
// default for invoices, which the first charge after the trial uses.
describe('adding a card during the trial', () => {
  it('opens the portal on the payment method page, back to Billing after', async () => {
    process.env.FRONTEND_URL = 'https://app.example';
    const { service } = build();

    await service.createBillingPortalLink('cus_new', 'card');

    expect(createPortal).toHaveBeenCalledWith({
      customer: 'cus_new',
      return_url: 'https://app.example/billing',
      flow_data: {
        type: 'payment_method_update',
        after_completion: { type: 'redirect', redirect: { return_url: 'https://app.example/billing?card=added' } },
      },
    });
  });

  it('from "End the trial now", comes back to confirm the payment', async () => {
    process.env.FRONTEND_URL = 'https://app.example';
    const { service } = build();

    await service.createBillingPortalLink('cus_new', 'card-now');

    expect(createPortal.mock.calls[0][0].flow_data.after_completion.redirect.return_url).toBe(
      'https://app.example/billing?finishTrial=true'
    );
  });

  it('the plain portal link is unchanged', async () => {
    process.env.FRONTEND_URL = 'https://app.example';
    const { service } = build();

    await service.createBillingPortalLink('cus_new');

    expect(createPortal).toHaveBeenCalledWith({ customer: 'cus_new', return_url: 'https://app.example/billing' });
  });
});

// Stripe's portal carries the name of the Stripe account, the company's. The
// page a trial adds its card on said "BK Company" and nothing about Postra;
// Postra's sessions use a configuration whose headline says how they relate.
describe("the portal says whose it is", () => {
  const headline = 'Postra is a trading name of B K Company';

  it('uses the configuration that is there', async () => {
    listPortalConfigurations.mockResolvedValue({
      data: [
        { id: 'bpc_default', metadata: {}, business_profile: { headline: null } },
        { id: 'bpc_postra', metadata: { service: 'gitroom' }, business_profile: { headline } },
      ],
    });
    const { service } = build();

    await service.createBillingPortalLink('cus_new', 'card');

    expect(createPortal.mock.calls[0][0].configuration).toBe('bpc_postra');
    expect(createPortalConfiguration).not.toHaveBeenCalled();
  });

  it('makes it once when it is missing: cards, invoices and details, no plan changes', async () => {
    listPortalConfigurations.mockResolvedValue({ data: [{ id: 'bpc_default', metadata: {}, business_profile: { headline: null } }] });
    createPortalConfiguration.mockResolvedValue({ id: 'bpc_made' });
    const { service } = build();

    await service.createBillingPortalLink('cus_new');
    await service.createBillingPortalLink('cus_new');

    expect(createPortalConfiguration).toHaveBeenCalledTimes(1);
    const [made, options] = createPortalConfiguration.mock.calls[0];
    expect(made.business_profile.headline).toBe(headline);
    expect(headline.length).toBeLessThanOrEqual(60);
    expect(made.metadata).toEqual({ service: 'gitroom' });
    expect(made.features.payment_method_update.enabled).toBe(true);
    expect(made.features.invoice_history.enabled).toBe(true);
    expect(made.features.subscription_cancel.enabled).toBe(false);
    expect(made.features.subscription_update.enabled).toBe(false);
    expect(options.idempotencyKey).toContain('portal-configuration');
    expect(createPortal.mock.calls.map((c) => c[0].configuration)).toEqual(['bpc_made', 'bpc_made']);
  });

  it('opens the default portal when Stripe refuses the configuration', async () => {
    listPortalConfigurations.mockRejectedValue(new Error('Stripe is down'));
    const { service } = build();

    await service.createBillingPortalLink('cus_new');

    expect(createPortal).toHaveBeenCalledWith({ customer: 'cus_new', return_url: 'https://app.example/billing' });
  });
});

// After a trial without a card ends, every page leads to the plan screen,
// which says the trial has ended instead of offering one.
describe('the plan screen after the trial', () => {
  it('knows a trial without a card ran to its end', async () => {
    const { service } = build(false);
    (service as any).listSubscriptions.mockResolvedValue([
      { id: 'sub_t', status: 'canceled', trial_end: 1000, canceled_at: 1000, metadata: { trial_no_card: '1' } },
    ]);

    expect((await service.embedded('track', 'org-1', 'user-1', body)).trialEnded).toBe(true);
  });

  it('a trial cancelled before its end, or none at all, is not "ended"', async () => {
    const { service } = build(false);
    (service as any).listSubscriptions.mockResolvedValue([
      { id: 'sub_t', status: 'canceled', trial_end: 1000, canceled_at: 500, metadata: { trial_no_card: '1' } },
    ]);
    expect((await service.embedded('track', 'org-1', 'user-1', body)).trialEnded).toBe(false);

    (service as any).listSubscriptions.mockResolvedValue([]);
    expect((await service.embedded('track', 'org-1', 'user-1', body)).trialEnded).toBe(false);
  });
});

// The trial bar says how many days are left and whether a card will keep the
// plan, from Stripe: the plan row does not hold the trial's end.
describe('the trial bar', () => {
  it('reads the end of the trial and whether there is a card', async () => {
    listSubscriptions.mockResolvedValue({ data: [{ id: 'sub_new', customer: 'cus_new', status: 'trialing', trial_end: 2000, default_payment_method: null }] });
    retrieveCustomer.mockResolvedValue({ id: 'cus_new', invoice_settings: { default_payment_method: null } });
    const { service } = build();

    expect(await service.trialStatus('cus_new')).toEqual({ endsAt: 2000 * 1000, hasCard: false, cancelled: false });
  });

  // Cancelled from Billing, the trial runs to its end and the plan ends with
  // it, with a card or without: the bar must not say a card keeps the plan.
  it('says when the trial was cancelled from Billing', async () => {
    listSubscriptions.mockResolvedValue({ data: [{ id: 'sub_new', customer: 'cus_new', status: 'trialing', trial_end: 2000, cancel_at_period_end: true, default_payment_method: null }] });
    retrieveCustomer.mockResolvedValue({ id: 'cus_new', invoice_settings: { default_payment_method: null } });
    const { service } = build();

    expect(await service.trialStatus('cus_new')).toEqual({ endsAt: 2000 * 1000, hasCard: false, cancelled: true });
  });

  // The trial bar asks on every page: one request to Stripe, not two.
  it('reads the card from the customer in the same answer', async () => {
    listSubscriptions.mockResolvedValue({
      data: [{ id: 'sub_new', customer: { id: 'cus_new', invoice_settings: { default_payment_method: 'pm_1' } }, status: 'trialing', trial_end: 2000, default_payment_method: null }],
    });
    retrieveCustomer.mockClear();
    const { service } = build();

    expect(await service.trialStatus('cus_new')).toEqual({ endsAt: 2000 * 1000, hasCard: true, cancelled: false });
    expect(listSubscriptions).toHaveBeenLastCalledWith({ customer: 'cus_new', limit: 100, expand: ['data.customer'] });
    expect(retrieveCustomer).not.toHaveBeenCalled();
  });

  it('no trial, no bar', async () => {
    listSubscriptions.mockResolvedValue({ data: [{ id: 'sub_new', status: 'active' }] });
    const { service } = build();

    expect(await service.trialStatus('cus_new')).toBeNull();
  });
});

// The Android app sells no plans; without a plan it says the trial ended.
describe('whether a trial without a card ran out', () => {
  const ranOut = { id: 's1', status: 'canceled', trial_end: 2000, canceled_at: 2000, metadata: { trial_no_card: '1' } };

  it('asks Stripe for the cancelled subscriptions of the customer only', async () => {
    listSubscriptions.mockResolvedValue({ data: [ranOut] });
    const { service } = build();

    expect(await service.trialRanOut('cus_new')).toBe(true);
    expect(listSubscriptions).toHaveBeenLastCalledWith({ customer: 'cus_new', status: 'canceled', limit: 100 });
  });

  it('a trial paid for and then refunded is not one', async () => {
    listSubscriptions.mockResolvedValue({ data: [{ ...ranOut, id: 's2', canceled_at: 2780 }] });
    listInvoices.mockResolvedValueOnce({ data: [{ status: 'paid', amount_paid: 1900 }] });
    const { service } = build();

    expect(await service.trialRanOut('cus_new')).toBe(false);
    expect(listInvoices).toHaveBeenLastCalledWith({ subscription: 's2', status: 'paid', limit: 10 });
  });

  it('a trial cancelled before its end, a refused repeat trial or a paid plan is not one', async () => {
    listSubscriptions.mockResolvedValue({
      data: [
        { ...ranOut, canceled_at: 1000 },
        { ...ranOut, metadata: { trial_no_card: '1', trial_rejected: '1' } },
        { ...ranOut, metadata: {} },
      ],
    });
    const { service } = build();

    expect(await service.trialRanOut('cus_new')).toBe(false);
  });
});

// Stripe refuses an invoice preview for a trial that has no card and is set to
// cancel ("The subscription will cancel at the end of the trial instead of
// generating an invoice"). The "End the trial now" dialog then fell back to
// "Your card is charged straight away".
describe('a trial without a card is not previewed as an invoice', () => {
  const trialing = {
    id: 'sub_new',
    customer: 'cus_new',
    status: 'trialing',
    trial_end: 2000,
    default_payment_method: null,
    metadata: { billing: 'PRO', period: 'MONTHLY', trial_no_card: '1' },
    items: { data: [{ id: 'si_1', price: { id: 'price_pro', unit_amount: 2900, currency: 'gbp' } }] },
  };
  beforeEach(() => {
    listSubscriptions.mockResolvedValue({ data: [trialing] });
    retrieveCustomer.mockResolvedValue({ id: 'cus_new', invoice_settings: { default_payment_method: null } });
    createPreview.mockRejectedValue(new Error('The subscription will cancel at the end of the trial instead of generating an invoice'));
  });

  it('"End the trial now" learns there is no card, with the plan\'s price', async () => {
    const { service } = build();

    expect(await service.finishTrialPreview('cus_new')).toEqual({ amount: 2900, currency: 'gbp', tier: 'PRO', period: 'MONTHLY', hasCard: false });
    expect(createPreview).not.toHaveBeenCalled();
  });

  it('a plan change during it costs nothing today and renews when the trial ends', async () => {
    const { service, organizationService } = build();
    (organizationService as any).getOrgById.mockResolvedValue({ id: 'org-1', paymentId: 'cus_new' });

    expect(await service.prorate('org-1', { billing: 'ULTIMATE', period: 'MONTHLY' } as any)).toEqual({
      price: 0,
      renewsOn: new Date(2000 * 1000).toISOString(),
      renewalPrice: expect.any(Number),
      scheduled: false,
      trialNoCard: true,
    });
    expect(createPreview).not.toHaveBeenCalled();
  });
});
