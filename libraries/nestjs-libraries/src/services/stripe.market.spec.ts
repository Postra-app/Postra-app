const createSession = jest.fn();
const createSubscription = jest.fn();
const updateSubscription = jest.fn();
const retrieveSubscription = jest.fn();
const listSubscriptions = jest.fn();
const listPrices = jest.fn();
const createPrice = jest.fn();
const updateCustomer = jest.fn();
const retrieveCustomer = jest.fn();
const listTaxIds = jest.fn();
const deleteTaxId = jest.fn();
const releaseSchedule = jest.fn();
const retrieveSchedule = jest.fn();
const createSchedule = jest.fn();
const updateSchedule = jest.fn();
const listProducts = jest.fn();
const updateProduct = jest.fn();

jest.mock('stripe', () => {
  const actual = jest.requireActual('stripe');
  const mock: any = jest.fn().mockImplementation(() => ({
    checkout: { sessions: { create: createSession } },
    customers: {
      update: updateCustomer,
      retrieve: retrieveCustomer,
      search: jest.fn().mockResolvedValue({ data: [] }),
      listTaxIds,
      deleteTaxId,
    },
    prices: { list: listPrices, create: createPrice },
    subscriptions: {
      create: createSubscription,
      update: updateSubscription,
      retrieve: retrieveSubscription,
      list: listSubscriptions,
    },
    subscriptionSchedules: { release: releaseSchedule, retrieve: retrieveSchedule, create: createSchedule, update: updateSchedule },
    products: { list: listProducts, update: updateProduct },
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
import { planAmount } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/plan.prices';
import { marketOf } from '@gitroom/helpers/market/market';

// One code, two markets: the UK sells in pounds without VAT, Poland in zloty
// with 23% VAT inside, and without it to a business with an EU VAT number.

const monthly = { billing: 'STANDARD', period: 'MONTHLY' } as any;
let mail = '';
let n = 0;

const build = () => {
  const organizationService = {
    getOrgById: jest.fn().mockResolvedValue({ id: 'org-1', paymentId: 'cus_1', allowTrial: true }),
    getOrgByCustomerId: jest.fn().mockResolvedValue({ id: 'org-1' }),
    endTrialOffer: jest.fn(),
  };
  const notificationService = { inAppNotification: jest.fn().mockResolvedValue(undefined), welcome: jest.fn().mockResolvedValue(true) };
  const service = new StripeService(
    { getSubscription: jest.fn().mockResolvedValue({ subscriptionTier: 'STANDARD' }) } as any,
    organizationService as any,
    { getUserById: jest.fn().mockResolvedValue({ id: 'user-1', email: mail }) } as any,
    notificationService as any
  );
  jest.spyOn(service as any, 'createOrGetCustomer').mockResolvedValue('cus_1');
  jest.spyOn(service as any, 'findOrCreateProduct').mockResolvedValue({ id: 'prod_1' });
  jest.spyOn(service as any, 'findAutoApplyPromotionCode').mockResolvedValue(null);
  return { service, organizationService, notificationService };
};

const env = { ...process.env };
afterAll(() => {
  process.env = env;
});

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.STRIPE_TAX_ENABLED;
  process.env.MARKET = 'pl';
  mail = `market.${Date.now()}.${++n}@example.com`;
  createSession.mockResolvedValue({ client_secret: 'cs', url: 'https://checkout.example' });
  createSubscription.mockResolvedValue({ id: 'sub_1', status: 'trialing' });
  updateSubscription.mockResolvedValue({ id: 'sub_1', status: 'active' });
  listSubscriptions.mockResolvedValue({ data: [] });
  listPrices.mockResolvedValue({ data: [] });
  createPrice.mockImplementation(async (p: any) => ({ id: 'price_new', ...p }));
  updateCustomer.mockResolvedValue({});
  retrieveCustomer.mockResolvedValue({ id: 'cus_1' });
});

describe('checkout in Poland', () => {
  it('charges a consumer 119 zł with the VAT inside', async () => {
    await build().service.embedded('org-1', 'user-1', monthly);

    expect(createPrice).toHaveBeenCalledWith(expect.objectContaining({ currency: 'pln', unit_amount: 11900, tax_behavior: 'inclusive' }));
    const [session] = createSession.mock.calls[0];
    expect(session.automatic_tax).toEqual({ enabled: true });
    expect(session.customer_update).toEqual({ address: 'auto' });
    expect(session).not.toHaveProperty('tax_id_collection');
  });

  it('charges a business 96,75 zł net and asks for its VAT number', async () => {
    await build().service.embedded('org-1', 'user-1', { ...monthly, buyer: 'business' });

    expect(createPrice).toHaveBeenCalledWith(expect.objectContaining({ currency: 'pln', unit_amount: 9675, tax_behavior: 'exclusive' }));
    const [session] = createSession.mock.calls[0];
    expect(session.tax_id_collection).toEqual({ enabled: true });
    expect(session.customer_update).toEqual({ address: 'auto', name: 'auto' });
  });

  it('does not take a price of the same amount in pounds, or the other kind', async () => {
    const month = { interval: 'month' };
    listPrices.mockResolvedValue({
      data: [
        { id: 'gbp', currency: 'gbp', unit_amount: 11900, recurring: month, tax_behavior: 'inclusive' },
        { id: 'net', currency: 'pln', unit_amount: 11900, recurring: month, tax_behavior: 'exclusive' },
        { id: 'right', currency: 'pln', unit_amount: 11900, recurring: month, tax_behavior: 'inclusive' },
      ],
    });
    await build().service.embedded('org-1', 'user-1', monthly);
    expect(createSession.mock.calls[0][0].line_items).toEqual([{ price: 'right', quantity: 1 }]);
  });
});

describe('checkout in the UK', () => {
  beforeEach(() => {
    process.env.MARKET = 'uk';
  });

  it('stays £19 with nothing about tax, also for somebody who says "business"', async () => {
    await build().service.embedded('org-1', 'user-1', { ...monthly, buyer: 'business' });

    const [price] = createPrice.mock.calls[0];
    expect(price).toEqual(expect.objectContaining({ currency: 'gbp', unit_amount: 1900, nickname: 'STANDARD MONTHLY' }));
    expect(price).not.toHaveProperty('tax_behavior');
    const [session] = createSession.mock.calls[0];
    for (const key of ['automatic_tax', 'tax_id_collection', 'customer_update', 'billing_address_collection']) {
      expect(session).not.toHaveProperty(key);
    }
  });

  it('starts a trial without placing the customer', async () => {
    await build().service.startTrial('org-uk', 'user-1', monthly, true, '83.0.0.1');
    expect(createSubscription.mock.calls[0][0]).not.toHaveProperty('automatic_tax');
    expect(updateCustomer.mock.calls.filter(([, p]) => p.tax || p.address)).toEqual([]);
  });

  it('works out tax once STRIPE_TAX_ENABLED is on, at the same price', async () => {
    process.env.STRIPE_TAX_ENABLED = 'true';
    await build().service.embedded('org-1', 'user-1', monthly);
    expect(createPrice.mock.calls[0][0].unit_amount).toBe(1900);
    expect(createSession.mock.calls[0][0].automatic_tax).toEqual({ enabled: true });
  });
});

describe('the trial in Poland', () => {
  it('collects tax and places the customer by the address of the request', async () => {
    await build().service.startTrial('org-pl-1', 'user-1', monthly, true, '83.0.0.1');
    expect(updateCustomer).toHaveBeenCalledWith('cus_1', { tax: { ip_address: '83.0.0.1', validate_location: 'immediately' } });
    expect(createSubscription.mock.calls[0][0].automatic_tax).toEqual({ enabled: true });
  });

  it('starts also when Stripe cannot place that address', async () => {
    updateCustomer.mockImplementation(async (_: string, p: any) => {
      if (p.tax) throw new Error('customer_tax_location_invalid');
      return {};
    });
    await build().service.startTrial('org-pl-2', 'user-1', monthly, true, '10.0.0.1');
    expect(updateCustomer).toHaveBeenCalledWith('cus_1', { address: { country: 'PL' } });
    expect(createSubscription).toHaveBeenCalledTimes(1);
  });

  it('keeps an address the customer already gave', async () => {
    retrieveCustomer.mockResolvedValue({ id: 'cus_1', address: { country: 'DE' } });
    await build().service.startTrial('org-pl-3', 'user-1', monthly, true, '83.0.0.1');
    expect(updateCustomer.mock.calls.filter(([, p]) => p.tax || p.address)).toEqual([]);
  });
});

describe('the answer from VIES', () => {
  const subscription = (amount: number, tax_behavior: string) => ({
    id: 'sub_1',
    status: 'active',
    metadata: { service: 'gitroom', billing: 'STANDARD', period: 'MONTHLY' },
    items: { data: [{ id: 'si_1', price: { unit_amount: amount, tax_behavior, currency: 'pln', recurring: { interval: 'month' }, product: { id: 'prod_1', name: 'STANDARD', metadata: { tier: 'STANDARD' } } } }] },
  });
  const event = { data: { object: { id: 'txi_1', type: 'eu_vat', customer: 'cus_1' } } } as any;
  const holds = (sub: any, status?: string) => {
    listSubscriptions.mockResolvedValue({ data: [sub] });
    retrieveSubscription.mockResolvedValue(sub);
    listTaxIds.mockResolvedValue({ data: status ? [{ id: 'txi_1', verification: { status } }] : [] });
  };

  it('"unverified": back to the price with VAT, the number removed, the customer told', async () => {
    holds(subscription(9675, 'exclusive'), 'unverified');
    const { service, notificationService } = build();
    await service.taxIdChecked(event);

    expect(createPrice.mock.calls[0][0]).toEqual(expect.objectContaining({ unit_amount: 11900, tax_behavior: 'inclusive' }));
    expect(updateSubscription).toHaveBeenCalledWith('sub_1', { proration_behavior: 'none', items: [{ id: 'si_1', price: 'price_new', quantity: 1 }] });
    expect(deleteTaxId).toHaveBeenCalledWith('cus_1', 'txi_1');
    expect(notificationService.inAppNotification).toHaveBeenCalledTimes(1);
  });

  it('"verified" on a number added during the plan: the net price from the next invoice', async () => {
    holds(subscription(11900, 'inclusive'), 'verified');
    await build().service.taxIdChecked(event);
    expect(createPrice.mock.calls[0][0]).toEqual(expect.objectContaining({ unit_amount: 9675, tax_behavior: 'exclusive' }));
    expect(updateSubscription).toHaveBeenCalledTimes(1);
    expect(deleteTaxId).not.toHaveBeenCalled();
  });

  it.each(['pending', 'unavailable', undefined])('%s: nothing changes', async (status) => {
    holds(subscription(9675, 'exclusive'), status);
    await build().service.taxIdChecked(event);
    expect(updateSubscription).not.toHaveBeenCalled();
    expect(deleteTaxId).not.toHaveBeenCalled();
  });

  it('leaves a subscription on an older price alone', async () => {
    holds(subscription(9900, 'inclusive'), 'verified');
    await build().service.taxIdChecked(event);
    expect(updateSubscription).not.toHaveBeenCalled();
  });

  it('does nothing in the UK, or for a customer of another business', async () => {
    holds(subscription(9675, 'exclusive'), 'unverified');
    const { service, organizationService } = build();
    organizationService.getOrgByCustomerId.mockResolvedValue(null);
    await service.taxIdChecked(event);
    process.env.MARKET = 'uk';
    await service.taxIdChecked(event);
    expect(deleteTaxId).not.toHaveBeenCalled();
    expect(updateSubscription).not.toHaveBeenCalled();
  });

  it('a removed number: back to the price with VAT, unless another one stands', async () => {
    holds(subscription(9675, 'exclusive'));
    listTaxIds.mockResolvedValue({ data: [{ id: 'txi_2', type: 'eu_vat', verification: { status: 'verified' } }] });
    await build().service.taxIdRemoved(event);
    expect(updateSubscription).not.toHaveBeenCalled();

    listTaxIds.mockResolvedValue({ data: [] });
    await build().service.taxIdRemoved(event);
    expect(createPrice.mock.calls[0][0]).toEqual(expect.objectContaining({ unit_amount: 11900, tax_behavior: 'inclusive' }));
    expect(updateSubscription).toHaveBeenCalledTimes(1);
  });

  // The schedule was released first and the lower plan lived only in memory:
  // Stripe failing right after it left the customer on the higher plan.
  it('a lower plan waiting for the renewal survives Stripe failing half way', async () => {
    const day = 86_400;
    const now = Math.floor(Date.now() / 1000);
    const pro: any = subscription(18900, 'exclusive');
    pro.metadata = { service: 'gitroom', billing: 'PRO', period: 'MONTHLY' };
    pro.items.data[0].price.product = { id: 'prod_2', name: 'PRO', metadata: { tier: 'PRO' } };
    pro.items.data[0].price.unit_amount = planAmount('PRO', 'MONTHLY', marketOf('pl'), 'business');
    pro.items.data[0].current_period_end = now + 10 * day;
    pro.schedule = 'sched_1';
    holds(pro, 'unverified');
    retrieveSchedule.mockResolvedValue({
      current_phase: { start_date: now - 20 * day, end_date: now + 10 * day },
      phases: [{ start_date: now + 10 * day, metadata: { billing: 'STANDARD', period: 'MONTHLY' } }],
    });
    // Stripe as it would behave: metadata sticks, a released schedule is gone.
    releaseSchedule.mockImplementation(async () => {
      pro.schedule = null;
    });
    createSchedule.mockResolvedValue({ id: 'sched_2' });
    let down = true;
    updateSubscription.mockImplementation(async (_id: string, change: any) => {
      if (change.items && down) {
        throw new Error('Stripe is down');
      }
      Object.assign(pro.metadata, change.metadata);
      return { ...pro };
    });

    await expect(build().service.taxIdChecked(event)).rejects.toThrow('Stripe is down');
    expect(pro.schedule).toBeNull();
    expect(updateSchedule).not.toHaveBeenCalled();

    down = false;
    await build().service.taxIdChecked(event);
    expect(updateSchedule).toHaveBeenCalledTimes(1);
    const [, change] = updateSchedule.mock.calls[0];
    expect(change.phases[1].metadata).toEqual({ service: 'gitroom', billing: 'STANDARD', period: 'MONTHLY' });
    expect(pro.metadata.waitingPlan).toBe('');
  });
});

describe('the tax code of a plan', () => {
  const product = (tax_code: string | null) => ({ id: 'prod_1', name: 'STANDARD', metadata: { tier: 'STANDARD' }, tax_code });
  const find = async (tax_code: string | null) => {
    listProducts.mockResolvedValue({ data: [product(tax_code)] });
    updateProduct.mockImplementation(async (_id: string, change: any) => ({ ...product(null), ...change }));
    const { service } = build();
    (service as any).findOrCreateProduct.mockRestore();
    return (service as any).findOrCreateProduct('STANDARD');
  };

  it('goes onto a product made before tax was collected, once', async () => {
    expect((await find(null)).tax_code).toBe('txcd_10103001');
    expect(updateProduct).toHaveBeenCalledWith('prod_1', { tax_code: 'txcd_10103001' });
    updateProduct.mockClear();
    await find('txcd_10103001');
    expect(updateProduct).not.toHaveBeenCalled();
  });

  it('is left alone where no tax is collected', async () => {
    process.env.MARKET = 'uk';
    await find(null);
    expect(updateProduct).not.toHaveBeenCalled();
  });
});
