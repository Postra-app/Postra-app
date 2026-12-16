// Who an organisation is in the report: pays, is on a trial, has a plan for
// free, or is the operator's own.
export type CustomerKind = 'PAID' | 'TRIAL' | 'FREE' | 'INTERNAL';

/**
 * What AI cost us, from AiUsage rows — the margin guard: an organisation
 * whose AI costs more than 70% of what it pays is one to look at before it
 * eats the margin.
 *
 * Text prices per 1M tokens from developers.openai.com/api/docs/pricing
 * (2026-12-12, standard tier). Per unit: an image ≈ $0.053 (OpenAI's image
 * calculator, the plan's analysis), a Veo 3.1 Lite clip at 1080p 35 kie.ai
 * credits = $0.175 (Fast, switched off by kie.ai on 2026-12-09, was 65 credits = $0.325), Whisper $0.006 a minute. Change a price here and in the
 * spec together.
 */
export const AI_PRICES_USD: Record<string, { input: number; cached: number; output: number }> = {
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 },
  'gpt-5.6-luna': { input: 0.2, cached: 0.02, output: 1.2 },
  'gpt-5.6-terra': { input: 2, cached: 0.2, output: 12 },
  'gpt-5.5': { input: 5, cached: 0.5, output: 30 },
  'gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.5 },
  'gpt-4.1': { input: 2, cached: 0.5, output: 8 },
  // The models before gpt-6-luna stay for the usage rows they left.
  'gpt-4o': { input: 2.5, cached: 1.25, output: 10 },
  'gpt-4.1-mini': { input: 0.4, cached: 0.1, output: 1.6 },
  'text-embedding-3-small': { input: 0.02, cached: 0.02, output: 0 },
  'text-embedding-3-large': { input: 0.13, cached: 0.13, output: 0 },
};

// A model missing from the table is priced like the dearest one, so a new
// model can only make the guard louder, never quieter.
const DEAREST = AI_PRICES_USD['gpt-5.5'];

const PER_UNIT_USD: Record<string, (model: string) => number> = {
  // Recraft's background removal through kie.ai (1 credit); every other
  // image is gpt-image.
  images: (model) => (model === 'recraft-remove-background' ? 0.005 : 0.053),
  videos: (model) =>
    model === 'veo3_lite' ? 0.175 : model === 'veo3_fast' ? 0.325 : 0.4,
  seconds: () => 0.006 / 60,
  messages: () => 0,
};

export interface UsageRow {
  model: string;
  unit: string;
  inputAmount?: number | null;
  cachedAmount?: number | null;
  outputAmount?: number | null;
}

export const costOfUsage = (rows: UsageRow[]) => {
  const unknown = new Set<string>();
  let usd = 0;
  for (const row of rows) {
    const input = row.inputAmount ?? 0;
    if (row.unit && row.unit !== 'tokens') {
      const price = PER_UNIT_USD[row.unit];
      usd += price ? input * price(row.model) : 0;
      continue;
    }
    const known = AI_PRICES_USD[row.model];
    if (!known) unknown.add(row.model);
    const price = known || DEAREST;
    const cached = Math.min(row.cachedAmount ?? 0, input);
    usd +=
      ((input - cached) * price.input + cached * price.cached + (row.outputAmount ?? 0) * price.output) /
      1_000_000;
  }
  return { usd, unknownModels: [...unknown] };
};

export interface MarginOrg {
  id: string;
  name: string;
  tier: string | null;
  kind: CustomerKind;
  // What the organisation really pays a month, in pounds.
  paysGbp: number;
}

export interface MarginRow {
  organizationId: string;
  name: string;
  tier: string | null;
  kind: CustomerKind;
  paysGbp: number;
  costUsd: number;
  costGbp: number;
  // AI cost as a part of the payment; null when nothing is paid.
  share: number | null;
  alert: boolean;
}

export interface MarginSettings {
  usdPerGbp: number;
  threshold: number;
  freeLimitGbp: number;
}

/**
 * Each organisation's AI cost against what it really pays. A plan given for
 * free and a trial pay nothing, however much their plan costs on the price
 * list, so they are measured against an amount instead. The operator's own
 * organisations are left out. The report only tells: it blocks nobody.
 */
export const marginReport = (
  orgs: MarginOrg[],
  costUsdByOrg: Record<string, number>,
  { usdPerGbp, threshold, freeLimitGbp }: MarginSettings
): MarginRow[] =>
  orgs
    .filter((o) => o.kind !== 'INTERNAL')
    .map((o) => {
      const costUsd = costUsdByOrg[o.id] ?? 0;
      const costGbp = costUsd / usdPerGbp;
      const share = o.paysGbp > 0 ? costGbp / o.paysGbp : null;
      return {
        organizationId: o.id,
        name: o.name,
        tier: o.tier,
        kind: o.kind,
        paysGbp: o.paysGbp,
        costUsd,
        costGbp,
        share,
        alert: share === null ? costGbp >= freeLimitGbp : share >= threshold,
      };
    })
    .filter((r) => r.costUsd > 0)
    .sort((a, b) => b.costUsd - a.costUsd);

// The rate the plan's analysis used (mid-September 2026); MARGIN_USD_PER_GBP
// overrides it without a release, MARGIN_FREE_GBP the limit for organisations
// that pay nothing.
export const marginSettings = (): MarginSettings => ({
  usdPerGbp: Number(process.env.MARGIN_USD_PER_GBP) || 1.34,
  threshold: 0.7,
  freeLimitGbp: Number(process.env.MARGIN_FREE_GBP) || 5,
});
