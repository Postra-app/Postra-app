const retrieveSubscription = jest.fn();

jest.mock('stripe', () => {
  const actual = jest.requireActual('stripe');
  const mock: any = jest.fn().mockImplementation(() => ({
    subscriptions: { retrieve: retrieveSubscription },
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

// invoice.payment_succeeded used to look up the subscription and its user to
// send a purchase event to Meta's pixel. The pixel is gone: a paid invoice
// only clears the unpaid invoices of cancelled subscriptions when it is the
// first payment of a new one, and reads neither the subscription nor its user.
const invoice = (amount_paid: number, billing_reason = 'subscription_cycle') =>
  ({
    data: {
      object: {
        id: 'in_1',
        amount_paid,
        billing_reason,
        customer: 'cus_1',
        parent: { subscription_details: { subscription: 'sub_1' } },
      },
    },
  }) as any;

const build = () => {
  const userService = { getUserById: jest.fn() };
  const organizationService = { getOrgByCustomerId: jest.fn().mockResolvedValue({ id: 'org-1' }) };
  const notificationService = { welcome: jest.fn().mockResolvedValue(true) };
  const service = new StripeService({} as any, organizationService as any, userService as any, notificationService as any);
  const voidUnpaid = jest
    .spyOn(service as any, 'voidUnpaidInvoices')
    .mockResolvedValue(undefined);
  return { service, userService, voidUnpaid, organizationService, notificationService };
};

beforeEach(() => jest.clearAllMocks());

it('does nothing for the £0 invoice that starts a trial', async () => {
  const { service, voidUnpaid } = build();

  await expect(service.paymentSucceeded(invoice(0, 'subscription_create'))).resolves.toEqual({ ok: true });

  expect(voidUnpaid).not.toHaveBeenCalled();
});

it('voids the old unpaid invoices on the first payment of a new subscription', async () => {
  const { service, voidUnpaid } = build();

  await service.paymentSucceeded(invoice(1900, 'subscription_create'));

  expect(voidUnpaid).toHaveBeenCalledWith('cus_1');
});

it('reads neither the subscription nor the user of a paid invoice', async () => {
  const { service, userService, voidUnpaid } = build();

  await expect(service.paymentSucceeded(invoice(1900))).resolves.toEqual({ ok: true });

  expect(voidUnpaid).not.toHaveBeenCalled();
  expect(retrieveSubscription).not.toHaveBeenCalled();
  expect(userService.getUserById).not.toHaveBeenCalled();
});

// A customer who buys without a trial is welcomed with the first payment
// (one who started with a trial was welcomed then; NotificationService.welcome
// sends it once per organisation).
it('welcomes the customer on the first payment of a new subscription', async () => {
  const { service, organizationService, notificationService } = build();

  await service.paymentSucceeded(invoice(1900, 'subscription_create'));

  expect(organizationService.getOrgByCustomerId).toHaveBeenCalledWith('cus_1');
  expect(notificationService.welcome).toHaveBeenCalledWith('org-1');
});

// The first payment after a trial is a renewal to Stripe. The trial's notice
// carried the welcome; when that mail could not be sent, this payment sends it.
it('asks again on a later payment, for a welcome that was not sent at the start', async () => {
  const { service, notificationService } = build();

  await service.paymentSucceeded(invoice(1900));

  expect(notificationService.welcome).toHaveBeenCalledWith('org-1');
});

it('does not welcome on the £0 invoice of a trial', async () => {
  const { service, notificationService } = build();

  await service.paymentSucceeded(invoice(0, 'subscription_create'));

  expect(notificationService.welcome).not.toHaveBeenCalled();
});

it('a welcome that could not be sent does not fail the webhook', async () => {
  const { service, notificationService } = build();
  notificationService.welcome.mockRejectedValue(new Error('the mail queue is down'));

  await expect(service.paymentSucceeded(invoice(1900, 'subscription_create'))).resolves.toEqual({ ok: true });
});
