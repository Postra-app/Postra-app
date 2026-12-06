// The AI cooldown: an organisation with no plan at all waits an hour after
// signup before it can spend AI. A trial does not (Krzysztof, 2026-12-06): it
// has its own caps (pricing.ts TRIAL_*), the hour only moved their start, and
// the first trial from ChatGPT met it as a refusal on its first click. One rule for every
// way in: the Studio and composer buttons (AccountAgeGuard), the assistant,
// the public API and MCP (SubscriptionService.useCredit). Only the buttons
// had it, so a fresh trial asked the assistant or the API instead.
export const AI_COOLDOWN_MS = 60 * 60 * 1000;

// Whether the hour applies to an organisation: only when it has no live plan.
// A trial, a paid, comped or lifetime plan all have one.
export const aiHourApplies = (org: any): boolean =>
  !(org?.subscription && !org.subscription.deletedAt);

export const aiCooldownMessage = (
  createdAt: Date | string | null | undefined,
  now = Date.now()
): string | null => {
  if (!createdAt) {
    return null;
  }
  const age = now - new Date(createdAt).getTime();
  if (!(age < AI_COOLDOWN_MS)) {
    return null;
  }
  const minutesLeft = Math.max(1, Math.ceil((AI_COOLDOWN_MS - age) / 60_000));
  return `AI tools unlock one hour after signup, in ${minutesLeft} ${
    minutesLeft === 1 ? 'minute' : 'minutes'
  }. Try our templates in the meantime!`;
};

// When the hour ends, for the app to show before anyone clicks: an ISO time
// while the hour runs, null after it or when nothing waits (a paid plan).
export const aiUnlocksAt = (
  createdAt: Date | string | null | undefined,
  waits: boolean,
  now = Date.now()
): string | null => {
  if (!waits || !aiCooldownMessage(createdAt, now)) {
    return null;
  }
  return new Date(new Date(createdAt!).getTime() + AI_COOLDOWN_MS).toISOString();
};
