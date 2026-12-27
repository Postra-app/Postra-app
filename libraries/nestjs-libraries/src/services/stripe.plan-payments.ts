import Stripe from 'stripe';
import { monthsCovered, PlanPayment } from '@gitroom/nestjs-libraries/ai-cost/customer-month';
import { isMissingCustomerError } from '@gitroom/nestjs-libraries/services/stripe.errors';

const idOf = (x: string | { id: string } | null | undefined) =>
  typeof x === 'string' ? x : x?.id;

const day = 86_400;

/**
 * What a customer has ever paid for a plan, with Stripe's real fee and anything
 * given back: an old payment too, as it can be refunded this month. Only payments of an invoice a subscription made: the
 * account is shared with other businesses of the operator, and a one-off
 * charge is not a plan.
 *
 * Amounts are ours to keep and in the currency Stripe pays out: without the
 * VAT, which goes to the tax office, and after Stripe's exchange, so 119 zł is
 * not read as £119. The margin compares them with costs in pounds, so a payout
 * in another currency would need a rate here.
 */
export const planPayments = async (
  stripe: Stripe,
  customer: string
): Promise<PlanPayment[]> => {
  try {
    const plans = new Map<string, { months: number; net: number }>();
    for await (const invoice of stripe.invoices.list({
      customer,
      limit: 100,
      expand: ['data.payments'],
    })) {
      if (invoice.parent?.type !== 'subscription_details') continue;
      const days = Math.max(0, ...invoice.lines.data.map((l) => (l.period.end - l.period.start) / day));
      const tax = (invoice.total_taxes ?? []).reduce((all, t) => all + t.amount, 0);
      const net = invoice.total > 0 ? (invoice.total - tax) / invoice.total : 1;
      for (const payment of invoice.payments?.data ?? []) {
        const intent = idOf(payment.payment.payment_intent);
        if (intent) plans.set(intent, { months: monthsCovered(days), net });
      }
    }
    const payments: PlanPayment[] = [];
    if (!plans.size) return payments;
    for await (const charge of stripe.charges.list({
      customer,
      limit: 100,
      expand: ['data.balance_transaction', 'data.refunds'],
    })) {
      const plan = plans.get(idOf(charge.payment_intent) ?? '');
      if (charge.status !== 'succeeded' || !plan) continue;
      const balance = charge.balance_transaction as Stripe.BalanceTransaction | null;
      const rate = balance?.amount && charge.amount ? balance.amount / charge.amount : 1;
      const kept = (amount: number) => Math.round(amount * rate * plan.net);
      const back = (charge.refunds?.data ?? [])
        .filter((r) => r.status === 'succeeded')
        .map((r) => ({ at: new Date(r.created * 1000), amount: kept(r.amount), fee: 0 }));
      if (charge.disputed) {
        // Money a dispute took, and its fee; a dispute we won comes back as a
        // second, positive entry.
        for await (const dispute of stripe.disputes.list({ charge: charge.id, limit: 100 })) {
          for (const entry of dispute.balance_transactions) {
            back.push({ at: new Date(entry.created * 1000), amount: Math.round(-entry.amount * plan.net), fee: entry.fee });
          }
        }
      }
      payments.push({
        paidAt: new Date(charge.created * 1000),
        months: plan.months,
        amount: kept(charge.amount),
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
