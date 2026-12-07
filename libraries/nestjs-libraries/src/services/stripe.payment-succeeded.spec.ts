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
// first payment of a new one, and reads nothing about the customer.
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
  const service = new StripeService({} as any, {} as any, userService as any, {} as any);
  const voidUnpaid = jest
    .spyOn(service as any, 'voidUnpaidInvoices')
    .mockResolvedValue(undefined);
  return { service, userService, voidUnpaid };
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
