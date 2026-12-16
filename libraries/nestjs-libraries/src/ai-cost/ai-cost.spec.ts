import {
  AI_PRICES_USD,
  costOfUsage,
  CustomerKind,
  marginReport,
} from '@gitroom/nestjs-libraries/ai-cost/ai-cost';

// Prices from developers.openai.com/api/docs/pricing: pinned, so a change of
// price is a deliberate change here.
describe('AI cost', () => {
  it('prices the assistant model and the text models per 1M tokens', () => {
    expect(AI_PRICES_USD['gpt-6-luna']).toEqual({ input: 0.1, cached: 0.01, output: 0.5 });
    expect(AI_PRICES_USD['gpt-5.6-luna']).toEqual({ input: 0.2, cached: 0.02, output: 1.2 });
    expect(AI_PRICES_USD['gpt-5.5']).toEqual({ input: 5, cached: 0.5, output: 30 });
    expect(AI_PRICES_USD['gpt-4.1']).toEqual({ input: 2, cached: 0.5, output: 8 });
  });

  it('charges cached input at the cached price, the rest at the input price', () => {
    // 1M input of which 0.5M cached, 0.1M output on luna:
    // 0.5 × 0.20 + 0.5 × 0.02 + 0.1 × 1.20 = 0.10 + 0.01 + 0.12
    const { usd } = costOfUsage([
      { model: 'gpt-5.6-luna', unit: 'tokens', inputAmount: 1_000_000, cachedAmount: 500_000, outputAmount: 100_000 },
    ]);
    expect(usd).toBeCloseTo(0.23, 6);
  });

  it('prices images, video clips and transcription per unit; counted questions cost nothing', () => {
    const { usd } = costOfUsage([
      { model: 'gpt-image-2', unit: 'images', inputAmount: 10 },
      { model: 'veo3_fast', unit: 'videos', inputAmount: 2 },
      { model: 'veo3_lite', unit: 'videos', inputAmount: 2 },
      { model: 'whisper-1', unit: 'seconds', inputAmount: 600 },
      { model: 'message', unit: 'messages', inputAmount: 500 },
    ]);
    // 10 × 0.053 + 2 × 0.325 (Fast) + 2 × 0.175 (Lite) + 10 min × 0.006
    expect(usd).toBeCloseTo(0.53 + 0.65 + 0.35 + 0.06, 6);
  });

  it("prices Studio's background removal at kie.ai's price, not gpt-image's", () => {
    const { usd, unknownModels } = costOfUsage([
      { model: 'recraft-remove-background', unit: 'images', inputAmount: 100 },
    ]);
    expect(usd).toBeCloseTo(0.5, 6);
    expect(unknownModels).toEqual([]);
  });

  // /admin/ai-costs on prod 2026-10-09 listed gpt-4o (Studio's vision call,
  // studio-ai.service.ts) as unknown, priced like gpt-5.5.
  it('prices the Studio vision model gpt-4o at its own price', () => {
    const { usd, unknownModels } = costOfUsage([
      { model: 'gpt-4o', unit: 'tokens', inputAmount: 1_000_000, cachedAmount: 200_000, outputAmount: 100_000 },
    ]);
    // 0.8 × 2.50 + 0.2 × 1.25 + 0.1 × 10
    expect(usd).toBeCloseTo(2 + 0.25 + 1, 6);
    expect(unknownModels).toEqual([]);
  });

  it('prices an unknown model like the dearest one, and says which it was', () => {
    const { usd, unknownModels } = costOfUsage([
      { model: 'gpt-9-mystery', unit: 'tokens', inputAmount: 1_000_000, outputAmount: 0 },
    ]);
    expect(usd).toBeCloseTo(5, 6);
    expect(unknownModels).toEqual(['gpt-9-mystery']);
  });
});

describe('margin report', () => {
  const org = (id: string, kind: CustomerKind, tier: string | null, paysGbp: number) => ({ id, name: id, kind, tier, paysGbp });
  const orgs = [
    org('starter', 'PAID', 'STANDARD', 19),
    org('yearly', 'PAID', 'ULTIMATE', 790 / 12),
    org('trial', 'TRIAL', 'PRO', 0),
    org('gift', 'FREE', 'PRO', 0),
    org('light', 'FREE', 'PRO', 0),
    org('ours', 'INTERNAL', 'ULTIMATE', 0),
    org('idle', 'PAID', 'PRO', 29),
  ];
  const costs = { starter: 18, yearly: 10, trial: 40, gift: 7, light: 6, ours: 500 };
  const report = marginReport(orgs, costs, { usdPerGbp: 1.34, threshold: 0.7, freeLimitGbp: 5 });
  const row = (id: string) => report.find((r) => r.organizationId === id);

  it('flags an organisation whose AI cost passes 70% of what it pays, in pounds', () => {
    // £19 = $25.46 at 1.34; $18 = 70.7%.
    expect(row('starter')).toMatchObject({ paysGbp: 19, alert: true });
    expect(row('starter')!.share).toBeCloseTo(18 / 1.34 / 19, 6);
    expect(row('yearly')!.alert).toBe(false);
  });

  // A Pro plan given to a guest used to look like one that pays £29: $7 of AI
  // was 18% of it and nobody was told.
  it('measures a plan nobody pays for against an amount, not against its price', () => {
    expect(row('gift')).toMatchObject({ kind: 'FREE', paysGbp: 0, share: null, alert: true });
    expect(row('light')).toMatchObject({ share: null, alert: false });
    expect(row('trial')).toMatchObject({ kind: 'TRIAL', share: null, alert: true });
  });

  it('leaves out our own organisations and those that used no AI, the dearest first', () => {
    expect(report.map((r) => r.organizationId)).toEqual(['trial', 'starter', 'yearly', 'gift', 'light']);
  });
});
