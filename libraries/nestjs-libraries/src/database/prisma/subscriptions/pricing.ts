import dayjs from 'dayjs';

export interface PricingInnerInterface {
  current: string;
  month_price: number;
  year_price: number;
  channel?: number;
  // Platform identifiers a tier may connect. `channel` still caps the TOTAL
  // number of channels; this caps WHICH platforms unlock. Enforced at connect
  // (integrations.controller.getIntegrationUrl) and on downgrade
  // (subscription.service.modifySubscription). Edit this list to move a
  // platform between tiers. NOTE: a platform must ALSO be in
  // integration.manager `enabledProviders` to appear in the picker.
  allowedProviders: string[];
  posts_per_month: number;
  // Team seat allowance INCLUDING the owner. 1 = solo (owner only, cannot
  // invite). Enforced at invite (permissions.service TEAM_MEMBERS) and
  // reconciled on tier change (subscription.service → reconcileTeamSeats).
  team_members: number;
  ai: boolean;
  image_generator?: boolean;
  image_generation_count: number;
  generate_videos: number;
  public_api: boolean;
  webhooks: number;
  autoPost: boolean;
  // Max number of RSS autopost feeds an org may run concurrently. Each feed
  // polls hourly and burns AI tokens per new article, so it is capped per plan
  // independently of the `autoPost` on/off flag.
  autoPostLimit: number;
  // The assistant (chat and MCP ask_postra) has no visible limit: a monthly
  // fair use of questions per organisation stops a bot or a script, not a
  // person (~100 per working day). On gpt-5.6-luna a typical question costs
  // ~$0.0025, the whole allowance ~$5.50. Enforced in copilot.controller and start.mcp
  // via SubscriptionService.checkCredits('ai_agent'), counted from AiUsage
  // (engine 'agent', unit 'messages').
  agent_messages: number;
  // Space for the media library (every file uploaded or made in Postra),
  // in GB. A library cannot grow without end on a
  // £19 plan; files deleted from the library stop counting at once.
  media_storage_gb: number;
}
export interface PricingInterface {
  [key: string]: PricingInnerInterface;
}
// Per-tier platform entitlements. Each tier includes the one below it plus a
// few more. Starter is the platforms a small UK business actually runs on:
// LinkedIn both ways, the personal profile (freelancers and B2B sellers live
// there) and the company Page; its slots still cap usage. Instagram comes both ways, through
// a Facebook Page and without one: one platform, two logins.
// Pinterest is there too: visual small businesses live on it
// and every rival offers it on its cheapest plan. So are Threads, Bluesky,
// Mastodon and Telegram: their APIs cost nothing per post. Pro adds YouTube,
// Google Business Profile and Dev.to (articles, for people who
// write as well as post); X (our X API volume is capped), Discord, Slack
// and WordPress stay Business-only, so Business is every platform.
const STARTER_PROVIDERS = [
  'facebook',
  'instagram',
  'instagram-standalone',
  'tiktok',
  'linkedin',
  'linkedin-page',
  'pinterest',
  'threads',
  'bluesky',
  'mastodon',
  'telegram',
];
const PRO_PROVIDERS = [
  ...STARTER_PROVIDERS,
  'youtube',
  // Google Business Profile (posts on Google Search and Maps): from Pro, a
  // reason for a local business to step up from Starter.
  'gmb',
  // Dev.to: one article per post, with the customer's own API key.
  'devto',
];
const BUSINESS_PROVIDERS = [
  ...PRO_PROVIDERS,
  'x',
  'discord',
  'slack',
  'wordpress',
];

// Assistant questions a month, every paid plan (see agent_messages).
export const AGENT_FAIR_USE_MESSAGES = 2200;

export const pricing: PricingInterface = {
  FREE: {
    current: 'FREE',
    month_price: 0,
    year_price: 0,
    channel: 3,
    allowedProviders: STARTER_PROVIDERS,
    image_generation_count: 0,
    posts_per_month: 0,
    team_members: 1,
    ai: false,
    image_generator: false,
    public_api: false,
    webhooks: 0,
    autoPost: false,
    autoPostLimit: 0,
    generate_videos: 0,
    agent_messages: 0,
    media_storage_gb: 2,
  },
  // £19 (was £12): with 75 AI images, 15 AI videos and
  // 5 Auto Post feeds. No paid plan limits posts (Starter had 400 a month). Stripe prices are found or made by amount
  // (stripe.service), so a running £12 subscription keeps its price.
  STANDARD: {
    current: 'STANDARD',
    month_price: 19,
    year_price: 190,
    channel: 4,
    allowedProviders: STARTER_PROVIDERS,
    posts_per_month: 1000000,
    image_generation_count: 75,
    team_members: 1,
    ai: true,
    image_generator: true,
    public_api: true,
    webhooks: 2,
    autoPost: true,
    autoPostLimit: 5,
    generate_videos: 15,
    agent_messages: AGENT_FAIR_USE_MESSAGES,
    media_storage_gb: 20,
  },
  // Legacy, not purchasable (removed from BillingSubscribeDto). Kept so any
  // existing/grandfathered TEAM subscription still resolves.
  TEAM: {
    current: 'TEAM',
    month_price: 39,
    year_price: 374,
    channel: 10,
    allowedProviders: BUSINESS_PROVIDERS,
    posts_per_month: 1000000,
    image_generation_count: 100,
    team_members: 1000000,
    ai: true,
    image_generator: true,
    public_api: true,
    webhooks: 10,
    autoPost: true,
    autoPostLimit: 5,
    generate_videos: 10,
    agent_messages: AGENT_FAIR_USE_MESSAGES,
    media_storage_gb: 25,
  },
  PRO: {
    current: 'PRO',
    month_price: 29,
    year_price: 290,
    // For someone who runs several clients or places alone: three clients on
    // six platforms fit (was 8).
    channel: 20,
    allowedProviders: PRO_PROVIDERS,
    posts_per_month: 1000000,
    image_generation_count: 200,
    team_members: 3,
    ai: true,
    image_generator: true,
    public_api: true,
    webhooks: 30,
    autoPost: true,
    autoPostLimit: 10,
    generate_videos: 30,
    agent_messages: AGENT_FAIR_USE_MESSAGES,
    media_storage_gb: 50,
  },
  ULTIMATE: {
    current: 'ULTIMATE',
    month_price: 79,
    year_price: 790,
    // For agencies: one with 20 clients needs 60 to 100 channels (was 50). The quota is the workspace's,
    // shared by its team_members. Existing non-lifetime subscriptions are
    // raised with the sync-channel-slots command; lifetime ones carry 100.
    channel: 100,
    allowedProviders: BUSINESS_PROVIDERS,
    posts_per_month: 1000000,
    image_generation_count: 600,
    team_members: 5,
    ai: true,
    image_generator: true,
    public_api: true,
    webhooks: 10000,
    autoPost: true,
    autoPostLimit: 25,
    generate_videos: 60,
    agent_messages: AGENT_FAIR_USE_MESSAGES,
    media_storage_gb: 100,
  },
};

// User-facing plan labels. Internal enum keys stay (clean upstream sync); the UI
// only ever shows these names. STANDARD=Starter, PRO=Pro, ULTIMATE=Business, FREE=Trial.
export const planLabels: Record<string, string> = {
  FREE: 'Trial',
  STANDARD: 'Starter',
  PRO: 'Pro',
  ULTIMATE: 'Business',
  TEAM: 'Team',
};

export const planLabel = (tier?: string | null): string =>
  (tier && planLabels[tier]) || tier || '';

// How long the free trial runs. It starts without a card (sign-ups stopped at
// the card form) and
// Stripe cancels it at the end unless a card was added.
export const TRIAL_DAYS = 5;

// A Stripe trial runs on the paid tier the user picked, but with only
// this many channel slots — the tier's full quota unlocks on conversion. The
// platform allowlist is intentionally NOT reduced, so e.g. a Pro trial can
// still evaluate LinkedIn/YouTube on one of its capped slots.
export const TRIAL_CHANNEL_CAP = 2;

// The monthly post allowance resets on the subscription's anniversary day
// (or the org's, without one). Shared by the API policy and the agent tool.
export const postsCycleStart = (anchor: Date | string): Date => {
  const months = Math.abs(dayjs(anchor).diff(dayjs(), 'month'));
  return dayjs(anchor).add(months, 'month').toDate();
};

// The billing month that holds `at` (now by default), as [start, end). Posts
// count against the month they are published in: counting from the cycle's
// start with no end let posts scheduled for later months eat this month's
// allowance.
export const postsCycleWindow = (
  anchor: Date | string,
  at: Date | string = new Date()
) => {
  // Both ends from the subscription date: adding a month to a start already
  // clipped at month end (31 Jan -> 28 Feb -> 28 Mar) left days in no month.
  // An invalid date, or one so far out that a month after it is not a date
  // any more, kept the loops going forever and froze the process:
  // such a date counts as now, and the corrections are bounded (diff is off
  // by one month at most).
  const sane = (d: dayjs.Dayjs) =>
    d.isValid() && Math.abs(d.year() - dayjs().year()) <= 100;
  const from = sane(dayjs(anchor)) ? dayjs(anchor) : dayjs();
  const when = sane(dayjs(at)) ? dayjs(at) : dayjs();
  let months = when.diff(from, 'month');
  for (let i = 0; i < 3 && from.add(months, 'month').isAfter(when); i++) {
    months--;
  }
  for (let i = 0; i < 3 && !from.add(months + 1, 'month').isAfter(when); i++) {
    months++;
  }
  return {
    start: from.add(months, 'month').toDate(),
    end: from.add(months + 1, 'month').toDate(),
  };
};

// A trial shows AI video with one clip (~$0.18 at kie.ai), whatever the plan.
export const TRIAL_VIDEO_CLIPS = 1;

// What AI a trial may use, whatever the plan: enough to try every AI
// feature on the trial's posts, not a paid month's pool before the first
// payment. The full pool opens with the first payment or "End the trial now".
// Totals for the whole trial: a trial without a card costs at most about
// $0.84 of AI (10 images ~$0.53, 1 clip ~$0.18, 50 questions ~$0.13).
export const TRIAL_AI_IMAGES = 10;
export const TRIAL_AGENT_MESSAGES = 50;

// The AI that writes and edits (rewrite, chat, hashtags, alt text, captions,
// retouch, background removal) draws on no allowance: a trial has this many
// such actions a day (TrialAiDailyGuard), a paid plan only rate limits. About
// $0.002 an action, so a script on a trial costs ~$1 over the trial instead
// of ~$17 a day at the rate limits.
export const TRIAL_AI_ACTIONS_PER_DAY = 100;

// Suggestions while typing (copilot autocomplete, ~$0.002 each) come many to
// a post, so they have their own daily number on a trial; past it the editor
// simply stops suggesting.
export const TRIAL_AUTOCOMPLETE_PER_DAY = 300;

export const trialAiActionsMessage = (): string =>
  `Your free trial includes ${TRIAL_AI_ACTIONS_PER_DAY} AI actions a day (writing, hashtags, captions, retouch), and today's are used. They start again tomorrow; your plan has no daily limit. End the trial to start your plan now.`;

export const trialAiAllowance = (
  allowance: number,
  isTrailing: boolean | undefined,
  type: 'image_generation_count' | 'agent_messages' | 'generate_videos'
): number => {
  if (!isTrailing) {
    return allowance;
  }
  const cap =
    type === 'generate_videos'
      ? TRIAL_VIDEO_CLIPS
      : type === 'agent_messages'
      ? TRIAL_AGENT_MESSAGES
      : TRIAL_AI_IMAGES;
  return Math.min(allowance, cap);
};

// What the assistant says when its questions are used up: the month's fair
// use on a plan, the trial's allowance on a trial.
export const agentLimitMessage = (isTrailing: boolean | undefined): string =>
  isTrailing
    ? `You have used the ${TRIAL_AGENT_MESSAGES} questions to the AI assistant included in the trial. Your plan's full allowance opens with the first payment, or straight away if you end the trial early in Billing.`
    : `You have reached this month's fair-use limit for the AI assistant (${AGENT_FAIR_USE_MESSAGES.toLocaleString('en-GB')} questions, the same on every plan). It resets with your next billing month.`;

// What a trial may use whatever plan it runs on: the
// plan's own limits apply only from the first payment, so a Business trial is
// not 10 000 webhooks, 10 feeds and unlimited posts for free. Channels and AI
// have their own trial caps above.
export const TRIAL_LIMITS = {
  posts_per_month: 15,
  team_members: 1,
  webhooks: 1,
  autoPostLimit: 1,
  media_storage_gb: 2,
} as const;

// A plan's limits as the organisation may use them now: the plan itself, or
// the plan cut to TRIAL_LIMITS while trialing. Every check of posts, seats,
// webhooks and feeds reads this, so the API, the agent and the UI agree.
export const planLimits = (
  tier: string | null | undefined,
  isTrailing?: boolean | null
): PricingInnerInterface => {
  const plan = pricing[tier || 'FREE'] || pricing.FREE;
  if (!isTrailing) {
    return plan;
  }
  return {
    ...plan,
    posts_per_month: Math.min(plan.posts_per_month, TRIAL_LIMITS.posts_per_month),
    team_members: Math.min(plan.team_members, TRIAL_LIMITS.team_members),
    webhooks: Math.min(plan.webhooks, TRIAL_LIMITS.webhooks),
    autoPostLimit: Math.min(plan.autoPostLimit, TRIAL_LIMITS.autoPostLimit),
    media_storage_gb: Math.min(plan.media_storage_gb, TRIAL_LIMITS.media_storage_gb),
  };
};

// The monthly post allowance of an organisation: its month runs with Stripe's
// invoices, as on the dashboard and in the public API, and a plan
// Stripe does not bill counts from its creation.
export const postAllowance = (
  subscription:
    | {
        subscriptionTier?: string | null;
        periodAnchor?: Date | null;
        createdAt?: Date | null;
      }
    | null
    | undefined,
  orgCreatedAt: Date | string,
  isTrailing?: boolean | null
) => ({
  anchor: subscription?.periodAnchor || subscription?.createdAt || orgCreatedAt,
  limit: planLimits(subscription?.subscriptionTier, isTrailing).posts_per_month,
});

/**
 * Channels that take a slot: every channel that is not disabled — including
 * one waiting to be reconnected, which comes back without asking for a slot.
 * Disabling is how a downgrade frees slots. One rule for every entry point
 * (connect, invite link, re-enable); they used to count three different ways.
 */
export const channelsInUse = (channels: { disabled?: boolean | null }[]): number =>
  channels.filter((c) => !c.disabled).length;

export const channelLimitFor = (org?: {
  isTrailing?: boolean;
  subscription?: { totalChannels: number } | null;
}): number => {
  const base = org?.subscription?.totalChannels || pricing.FREE.channel || 0;
  return org?.isTrailing ? Math.min(base, TRIAL_CHANNEL_CAP) : base;
};

/**
 * The tiers an admin may put an organization on without a payment.
 *
 * `pricing` also holds FREE, but FREE is not a `SubscriptionTier` in the
 * database — Prisma rejects the value, and the only route to FREE is deleting
 * the subscription row. Anything outside this list reaching the comp path used
 * to be a 500, or, for `__proto__`, a quiet 200.
 *
 * TEAM is left out for the same reason it is not purchasable: it is a hidden
 * legacy plan that undercuts Business, and "give them everything" is what
 * ULTIMATE is for.
 */
export const COMPABLE_TIERS = ['STANDARD', 'PRO', 'ULTIMATE'] as const;

export type CompableTier = (typeof COMPABLE_TIERS)[number];

// How long a comp lasts (months); null = until it is revoked.
export const COMP_MONTHS = [1, 3, 6, 12] as const;
// Why a plan was given away — kept on the subscription for the admin list.
export const COMP_REASONS = [
  'influencer',
  'compensation',
  'tester',
  'partner',
  // Put on by an offer link at sign-up (SignupOffer).
  'offer',
] as const;
export type CompReason = (typeof COMP_REASONS)[number];

// How many days an offer link can be used for after it is made.
export const OFFER_VALID_DAYS = [2, 7, 14, 30] as const;
// A sign-up through an offer link counts when it is made by the link's last
// day; the account may become active (the activation mail) this many days
// after that day and still get the plan.
export const OFFER_ACTIVATION_GRACE_DAYS = 7;
export const isOfferValidDays = (value: unknown): value is number =>
  (OFFER_VALID_DAYS as readonly unknown[]).includes(value);

export const isCompMonths = (value: unknown): value is number =>
  (COMP_MONTHS as readonly unknown[]).includes(value);
export const isCompReason = (value: unknown): value is CompReason =>
  (COMP_REASONS as readonly unknown[]).includes(value);

export const isCompableTier = (value: unknown): value is CompableTier =>
  typeof value === 'string' &&
  (COMPABLE_TIERS as readonly string[]).includes(value) &&
  Object.prototype.hasOwnProperty.call(pricing, value);
