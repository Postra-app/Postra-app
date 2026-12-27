import { incomeInMonth, parseMonth } from '@gitroom/nestjs-libraries/ai-cost/customer-month';
import { planPayments } from './stripe.plan-payments';

const t = (day: string) => Math.floor(Date.parse(`${day}T12:00:00Z`) / 1000);
async function* each<T>(items: T[]) {
  yield* items;
}
const invoice = (intent: string, from: string, to: string, type = 'subscription_details') => ({
  parent: { type },
  lines: { data: [{ period: { start: t(from), end: t(to) } }] },
  payments: { data: [{ payment: { payment_intent: intent } }] },
});
const charge = (intent: string | null, over: object = {}) => ({
  id: `ch_${intent}`,
  status: 'succeeded',
  payment_intent: intent,
  created: t('2026-12-09'),
  amount: 1900,
  balance_transaction: { fee: 73 },
  refunds: { data: [] },
  disputed: false,
  ...over,
});
const stripeWith = (invoices: object[], charges: object[], disputes: object[] = []) =>
  ({
    invoices: { list: () => each(invoices) },
    charges: { list: () => each(charges) },
    disputes: { list: () => each(disputes) },
  }) as any;

describe('payments for a plan', () => {
  it('reads the payment with Stripe’s real fee', async () => {
    const stripe = stripeWith([invoice('pi_1', '2026-12-09', '2027-01-09')], [charge('pi_1')]);
    expect(await planPayments(stripe, 'cus_1')).toEqual([
      { paidAt: new Date('2026-12-09T12:00:00Z'), months: 1, amount: 1900, fee: 73, back: [] },
    ]);
  });

  // 119 zł is 22,25 zł of VAT and, after Stripe's exchange, about £22.44.
  it('counts a payment in zloty in pounds and without its VAT, the refund too', async () => {
    const paid = { ...invoice('pi_1', '2026-12-09', '2027-01-09'), total: 11900, total_taxes: [{ amount: 2225 }] };
    const stripe = stripeWith(
      [paid],
      [
        charge('pi_1', {
          amount: 11900,
          balance_transaction: { amount: 2244, currency: 'gbp', fee: 120 },
          refunds: { data: [{ status: 'succeeded', created: t('2026-12-10'), amount: 11900 }] },
        }),
      ]
    );
    const [payment] = await planPayments(stripe, 'cus_1');
    expect([payment.amount, payment.fee, payment.back[0].amount]).toEqual([1824, 120, 1824]);
  });

  it('reads a payment of two years ago: its refund can come this month', async () => {
    // Filters by date the way Stripe does.
    const list = (items: { created: number }[]) => ({
      list: (q: { created?: { gte: number } }) =>
        each(items.filter((i) => i.created >= (q.created?.gte ?? 0))),
    });
    const old = { created: t('2024-12-09') };
    const stripe = {
      invoices: list([{ ...invoice('pi_1', '2024-12-09', '2025-01-09'), ...old }]),
      charges: list([
        charge('pi_1', {
          ...old,
          refunds: { data: [{ status: 'succeeded', created: t('2026-12-10'), amount: 1900 }] },
        }),
      ] as any),
    } as any;
    const payments = await planPayments(stripe, 'cus_1');
    expect(incomeInMonth(payments, parseMonth('2026-12')!)).toEqual({ income: -1900, fee: 0, refunded: 1900 });
  });

  it('reads a yearly plan as twelve months', async () => {
    const stripe = stripeWith([invoice('pi_1', '2026-12-09', '2027-12-09')], [charge('pi_1')]);
    expect((await planPayments(stripe, 'cus_1'))[0].months).toBe(12);
  });

  it('leaves out a payment that is not for a plan, and one that failed', async () => {
    const stripe = stripeWith(
      [invoice('pi_1', '2026-12-09', '2027-01-09'), invoice('pi_2', '2026-12-09', '2026-12-09', 'quote_details')],
      [charge('pi_1', { status: 'failed' }), charge('pi_2'), charge('pi_other'), charge(null)]
    );
    expect(await planPayments(stripe, 'cus_1')).toEqual([]);
  });

  it('reads refunds that went through, and a dispute with its fee', async () => {
    const stripe = stripeWith(
      [invoice('pi_1', '2026-12-09', '2027-01-09')],
      [
        charge('pi_1', {
          disputed: true,
          refunds: {
            data: [
              { status: 'succeeded', created: t('2026-12-10'), amount: 500 },
              { status: 'failed', created: t('2026-12-11'), amount: 900 },
            ],
          },
        }),
      ],
      [{ balance_transactions: [{ created: t('2026-12-20'), amount: -1400, fee: 2000 }] }]
    );
    expect((await planPayments(stripe, 'cus_1'))[0].back).toEqual([
      { at: new Date('2026-12-10T12:00:00Z'), amount: 500, fee: 0 },
      { at: new Date('2026-12-20T12:00:00Z'), amount: 1400, fee: 2000 },
    ]);
  });

  it('takes a customer deleted in Stripe as one who paid nothing, and lets other errors out', async () => {
    const failing = (err: object) =>
      ({
        invoices: {
          list: () => {
            throw err;
          },
        },
      }) as any;
    const missing = { code: 'resource_missing', param: 'customer', statusCode: 404, type: 'StripeInvalidRequestError', rawType: 'invalid_request_error' };
    expect(await planPayments(failing(missing), 'cus_1')).toEqual([]);
    await expect(planPayments(failing(new Error('Stripe is down')), 'cus_1')).rejects.toThrow('Stripe is down');
  });
});
