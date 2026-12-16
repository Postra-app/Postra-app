import { costOfUsage, CustomerKind, UsageRow } from '@gitroom/nestjs-libraries/ai-cost/ai-cost';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

/**
 * What is left of one customer in one calendar month (UTC): the payment, less
 * the payment provider's fee, the AI the customer used and the posts sent
 * through X's paid API. Pure arithmetic; customer-month.service.ts reads the
 * numbers and stores one row per organisation and month.
 */

/** Pence that came back out of a payment later: a refund, a dispute. */
export interface MoneyBack {
  at: Date;
  amount: number;
  fee?: number;
}

/** One payment for a plan. Amounts in pence. */
export interface PlanPayment {
  paidAt: Date;
  // How many months the payment covers: 1, or 12 for a yearly plan.
  months: number;
  amount: number;
  fee: number;
  back: MoneyBack[];
}

/** Months as one running number, so that December + 1 is January. */
export const monthIndex = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();
export const monthStart = (index: number) =>
  new Date(Date.UTC(Math.floor(index / 12), index % 12, 1));
export const monthName = (index: number) => monthStart(index).toISOString().slice(0, 7);
export const parseMonth = (name: string): number | undefined =>
  /^20\d{2}-(0[1-9]|1[0-2])$/.test(name) ? monthIndex(new Date(`${name}-01T00:00:00Z`)) : undefined;

/** The months a billing period spans, from its length in days. */
export const monthsCovered = (days: number) => Math.min(12, Math.max(1, Math.round(days / 30.4)));

const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);

/**
 * What the payments add to month `m`. A yearly plan is spread over twelve
 * months from the one it was paid in. Money given back counts in its own
 * month, together with what the earlier months had already taken for it, so a
 * month that is closed never changes. Rounded on the running total: the
 * months of a payment add up to it to the penny.
 */
export const incomeInMonth = (payments: PlanPayment[], m: number) => {
  const until = (p: PlanPayment, k: number) => {
    const start = monthIndex(p.paidAt);
    if (k < start) return { income: 0, fee: 0 };
    const part = Math.min(k - start + 1, p.months) / p.months;
    const back = p.back.filter((b) => monthIndex(b.at) <= k);
    return {
      income: Math.round((p.amount - sum(back.map((b) => b.amount))) * part),
      fee: Math.round(p.fee * part) + sum(back.map((b) => b.fee ?? 0)),
    };
  };
  let income = 0;
  let fee = 0;
  for (const p of payments) {
    const now = until(p, m);
    const before = until(p, m - 1);
    income += now.income - before.income;
    fee += now.fee - before.fee;
  }
  const refunded = sum(
    payments.flatMap((p) => p.back.filter((b) => monthIndex(b.at) === m).map((b) => b.amount))
  );
  return { income, fee, refunded };
};

/**
 * What the customer pays a month at the moment, for the margin guard: this
 * month's share, or last month's while this month's renewal is still to come.
 */
export const paysPerMonth = (payments: PlanPayment[], m: number) => {
  const { income, refunded } = incomeInMonth(payments, m);
  return Math.max(0, income || refunded ? income : incomeInMonth(payments, m - 1).income);
};

/**
 * Apple sells the plan at our price, takes the UK VAT out of it and keeps 15%
 * of the rest (the App Store Small Business Program). The app does not store
 * what Apple paid out, so this month's share is worked out from the price.
 */
export const appleMonth = (tier: string, period: string) => {
  const plan = pricing[tier];
  if (!plan) return { income: 0, fee: 0 };
  const income = Math.round(
    (period === 'YEARLY' ? plan.year_price / 12 : plan.month_price) * 100
  );
  return { income, fee: income - Math.round((income / 1.2) * 0.85) };
};

/**
 * Whether the App Store plan running now was already paid for in month `m`:
 * always for the current month, and for an earlier one when the period running
 * now started in it (bought on the 31st, read on the 1st).
 */
export const appleHadPaid = (period: string, expiresAt: Date | null, m: number, current: number) => {
  if (m >= current) return true;
  if (!expiresAt) return false;
  const start = new Date(expiresAt);
  start.setUTCMonth(start.getUTCMonth() - (period === 'YEARLY' ? 12 : 1));
  return monthIndex(start) <= m;
};

/** AI cost of one organisation, split the way its limits are. */
export const aiCostParts = (rows: UsageRow[]) => {
  const of = (test: (unit: string) => boolean) => costOfUsage(rows.filter((r) => test(r.unit))).usd;
  return {
    aiImagesUsd: of((u) => u === 'images'),
    aiVideosUsd: of((u) => u === 'videos'),
    aiTextUsd: of((u) => u !== 'images' && u !== 'videos'),
  };
};

// docs.x.com, X API pricing, 2026-12-16. Compared with X's own usage page over
// 30 days: the dearer one is a post that starts a thread and holds an https://
// address; a bare domain, or a link in a reply, is billed as a plain post.
const X_POST_USD = 0.015;
const X_POST_WITH_LINK_USD = 0.2;
export const xCostUsd = (posts: number, withLink: number) =>
  (posts - withLink) * X_POST_USD + withLink * X_POST_WITH_LINK_USD;

/** Who an organisation is in the report. */
export const customerKind = (o: {
  internal: boolean;
  pays: boolean;
  isTrailing: boolean;
  hasPlan: boolean;
}): CustomerKind =>
  o.internal ? 'INTERNAL' : o.pays ? 'PAID' : o.hasPlan && o.isTrailing ? 'TRIAL' : 'FREE';

/** Pence left in a month, before fixed costs. */
export const leftPence = (r: {
  incomePence: number;
  feePence: number;
  aiTextUsd: number;
  aiImagesUsd: number;
  aiVideosUsd: number;
  xUsd: number;
  usdPerGbp: number;
}) =>
  r.incomePence -
  r.feePence -
  Math.round(((r.aiTextUsd + r.aiImagesUsd + r.aiVideosUsd + r.xUsd) / r.usdPerGbp) * 100);
