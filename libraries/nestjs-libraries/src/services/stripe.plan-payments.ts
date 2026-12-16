import Stripe from 'stripe';
import { monthsCovered, PlanPayment } from '@gitroom/nestjs-libraries/ai-cost/customer-month';
import { isMissingCustomerError } from '@gitroom/nestjs-libraries/services/stripe.errors';

const idOf = (x: string | { id: string } | null | undefined) =>
  typeof x === 'string' ? x : x?.id;

const day = 86_400;

/**
 * What a customer paid for a plan since `since`, with Stripe's real fee and
 * anything given back. Only payments of an invoice a subscription made: the
 * account is shared with other businesses of the operator, and a one-off
 * charge is not a plan.
 */
export const planPayments = async (
  stripe: Stripe,
  customer: string,
  since: Date
): Promise<PlanPayment[]> => {
  const created = { gte: Math.floor(since.getTime() / 1000) };
  try {
    const months = new Map<string, number>();
    for await (const invoice of stripe.invoices.list({
      customer,
      created,
      limit: 100,
      expand: ['data.payments'],
    })) {
      if (invoice.parent?.type !== 'subscription_details') continue;
      const days = Math.max(0, ...invoice.lines.data.map((l) => (l.period.end - l.period.start) / day));
      for (const payment of invoice.payments?.data ?? []) {
        const intent = idOf(payment.payment.payment_intent);
        if (intent) months.set(intent, monthsCovered(days));
      }
    }
    const payments: PlanPayment[] = [];
    if (!months.size) return payments;
    for await (const charge of stripe.charges.list({
      customer,
      created,
      limit: 100,
      expand: ['data.balance_transaction', 'data.refunds'],
    })) {
      const covered = months.get(idOf(charge.payment_intent) ?? '');
      if (charge.status !== 'succeeded' || !covered) continue;
      const balance = charge.balance_transaction as Stripe.BalanceTransaction | null;
      const back = (charge.refunds?.data ?? [])
        .filter((r) => r.status === 'succeeded')
        .map((r) => ({ at: new Date(r.created * 1000), amount: r.amount, fee: 0 }));
      if (charge.disputed) {
        // Money a dispute took, and its fee; a dispute we won comes back as a
        // second, positive entry.
        for await (const dispute of stripe.disputes.list({ charge: charge.id, limit: 100 })) {
          for (const entry of dispute.balance_transactions) {
            back.push({ at: new Date(entry.created * 1000), amount: -entry.amount, fee: entry.fee });
          }
        }
      }
      payments.push({
        paidAt: new Date(charge.created * 1000),
        months: covered,
        amount: charge.amount,
        fee: balance?.fee ?? 0,
        back,
      });
    }
    return payments;
  } catch (err) {
    // A customer deleted in Stripe paid nothing we can still read.
    if (isMissingCustomerError(err)) return [];
    throw err;
  }
};
