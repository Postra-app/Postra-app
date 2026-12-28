import type { Market } from '@gitroom/helpers/market/market';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

export type PlanPeriod = 'MONTHLY' | 'YEARLY';
// `business`: buys with an EU VAT number and accounts for the VAT itself.
export type Buyer = 'consumer' | 'business';

// Zloty prices, with 23% VAT inside. The pound prices stay in pricing.ts,
// which also counts the margin. A year costs ten months in both.
const PLN: Record<string, number> = {
  FREE: 0,
  STANDARD: 119,
  PRO: 189,
  ULTIMATE: 499,
};

// Whether this market has a separate price without VAT for businesses.
export const sellsNet = (market: Market): boolean =>
  market.vatInPrices !== null;

// What a plan costs in this market, in minor units (pence, grosze).
//
// In a market with VAT in its prices a business pays a price of its own.
// Taking the VAT off the consumer's price is not enough: with a price that
// includes tax, Stripe leaves the total unchanged under the reverse charge,
// so a business would pay 119 zł and not 96,75 zł
// (docs.stripe.com/tax/zero-tax, "Reverse charge").
export const planAmount = (
  tier: string,
  period: PlanPeriod,
  market: Market,
  buyer: Buyer = 'consumer'
): number => {
  const yearly = period === 'YEARLY';
  let gross: number;
  if (market.currency === 'pln') {
    if (PLN[tier] === undefined) {
      throw new Error(`Plan ${tier} has no price in ${market.code}`);
    }
    gross = PLN[tier] * (yearly ? 10 : 1) * 100;
  } else {
    gross = pricing[tier][yearly ? 'year_price' : 'month_price'] * 100;
  }
  return buyer === 'business' && market.vatInPrices !== null
    ? Math.round(gross / (1 + market.vatInPrices))
    : gross;
};
