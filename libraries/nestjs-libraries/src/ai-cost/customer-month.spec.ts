import {
  aiCostParts,
  appleMonth,
  customerKind,
  incomeInMonth,
  leftPence,
  monthIndex,
  monthName,
  monthsCovered,
  parseMonth,
  paysPerMonth,
  PlanPayment,
  xCostUsd,
} from './customer-month';

const at = (day: string) => new Date(`${day}T12:00:00Z`);
const month = (name: string) => parseMonth(name)!;
const monthly: PlanPayment = { paidAt: at('2026-12-09'), months: 1, amount: 1900, fee: 73, back: [] };
const yearly: PlanPayment = { paidAt: at('2026-12-31'), months: 12, amount: 19000, fee: 450, back: [] };

describe('months', () => {
  it('run on across the new year', () => {
    expect(monthName(month('2026-12') + 1)).toBe('2027-01');
    expect(monthIndex(new Date('2026-12-31T23:59:59Z'))).toBe(month('2026-12'));
  });

  it('refuses a month that is not one', () => {
    for (const bad of ['2026-13', '2026-00', '2026-1', '2026-12-01', '', 'now']) {
      expect(parseMonth(bad)).toBeUndefined();
    }
  });

  it('reads a billing period as months', () => {
    expect([28, 31, 91, 365, 366, 3].map(monthsCovered)).toEqual([1, 1, 3, 12, 12, 1]);
  });
});

describe('income in a month', () => {
  it('counts a monthly payment in the month it was paid', () => {
    expect(incomeInMonth([monthly], month('2026-12'))).toEqual({ income: 1900, fee: 73, refunded: 0 });
    expect(incomeInMonth([monthly], month('2026-11')).income).toBe(0);
    expect(incomeInMonth([monthly], month('2027-01')).income).toBe(0);
  });

  it('spreads a yearly plan over twelve months, to the penny', () => {
    const months = Array.from({ length: 13 }, (_, i) => incomeInMonth([yearly], month('2026-12') + i));
    expect(months[0].income).toBe(1583);
    expect(months[12].income).toBe(0);
    expect(months.reduce((s, r) => s + r.income, 0)).toBe(19000);
    expect(months.reduce((s, r) => s + r.fee, 0)).toBe(450);
  });

  it('takes a later refund out of its own month and leaves the earlier one alone', () => {
    const refunded = { ...monthly, back: [{ at: at('2027-01-03'), amount: 1900 }] };
    expect(incomeInMonth([refunded], month('2026-12')).income).toBe(1900);
    expect(incomeInMonth([refunded], month('2027-01'))).toEqual({ income: -1900, fee: 0, refunded: 1900 });
  });

  it('takes back only what a yearly plan had counted so far', () => {
    const refunded = { ...yearly, back: [{ at: at('2027-01-10'), amount: 19000 }] };
    expect(incomeInMonth([refunded], month('2027-01')).income).toBe(-1583);
    expect(incomeInMonth([refunded], month('2027-02')).income).toBe(0);
  });

  it('counts the fee of a dispute in full, in the month of the dispute', () => {
    const disputed = { ...monthly, back: [{ at: at('2026-12-20'), amount: 1900, fee: 2000 }] };
    expect(incomeInMonth([disputed], month('2026-12'))).toEqual({ income: 0, fee: 2073, refunded: 1900 });
  });
});

describe('what a customer pays a month', () => {
  it('is last month’s payment until this month’s renewal comes', () => {
    expect(paysPerMonth([monthly], month('2026-12'))).toBe(1900);
    expect(paysPerMonth([monthly], month('2027-01'))).toBe(1900);
    expect(paysPerMonth([monthly], month('2027-02'))).toBe(0);
  });

  it('is a twelfth of a yearly plan, and nothing after a refund', () => {
    expect(paysPerMonth([yearly], month('2027-05'))).toBe(1583);
    expect(paysPerMonth([{ ...monthly, back: [{ at: at('2027-01-03'), amount: 1900 }] }], month('2027-01'))).toBe(0);
    expect(paysPerMonth([{ ...monthly, back: [{ at: at('2026-12-10'), amount: 1900 }] }], month('2026-12'))).toBe(0);
    expect(paysPerMonth([], month('2026-12'))).toBe(0);
  });

  it('leaves 85% of the price without VAT on an App Store plan', () => {
    expect(appleMonth('STANDARD', 'MONTHLY')).toEqual({ income: 1900, fee: 1900 - 1346 });
    expect(appleMonth('STANDARD', 'YEARLY').income).toBe(1583);
    expect(appleMonth('NO_SUCH_PLAN', 'MONTHLY')).toEqual({ income: 0, fee: 0 });
  });
});

describe('costs', () => {
  it('splits AI into texts, images and videos', () => {
    const parts = aiCostParts([
      { model: 'gpt-image', unit: 'images', inputAmount: 2 },
      { model: 'veo3_lite', unit: 'videos', inputAmount: 3 },
      { model: 'whisper-1', unit: 'seconds', inputAmount: 60 },
      { model: 'gpt-6-luna', unit: 'tokens', inputAmount: 1_000_000 },
    ]);
    expect(parts.aiImagesUsd).toBeCloseTo(0.106, 6);
    expect(parts.aiVideosUsd).toBeCloseTo(0.525, 6);
    expect(parts.aiTextUsd).toBeCloseTo(0.106, 6);
  });

  it('prices a post on X with a link apart from a plain one', () => {
    expect(xCostUsd(10, 2)).toBeCloseTo(8 * 0.015 + 2 * 0.2, 6);
  });

  it('leaves the payment less the fee, AI and X, in pence', () => {
    expect(
      leftPence({ incomePence: 1900, feePence: 73, aiTextUsd: 0.67, aiImagesUsd: 0, aiVideosUsd: 0.67, xUsd: 0, usdPerGbp: 1.34 })
    ).toBe(1727);
  });
});

describe('who an organisation is', () => {
  const base = { internal: false, pays: false, isTrailing: false, hasPlan: true };
  it('calls a plan nobody paid for free, whatever its price', () => {
    expect(customerKind(base)).toBe('FREE');
    expect(customerKind({ ...base, isTrailing: true })).toBe('TRIAL');
    expect(customerKind({ ...base, pays: true, isTrailing: true })).toBe('PAID');
    expect(customerKind({ ...base, pays: true, internal: true })).toBe('INTERNAL');
  });
});
