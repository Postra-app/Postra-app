import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

// What each plan includes, as the customer reads it on the paywall and in
// Billing. Built from pricing.ts so the list can never promise more (or less)
// than the backend enforces; the landing page (postra.co.uk) says the same.
export interface PlanFeature {
  key: string;
  text: string;
  vars?: Record<string, string | number>;
}

export const PLATFORM_NAMES: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  // Instagram without a Facebook Page: the same platform, named once.
  'instagram-standalone': 'Instagram',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
  youtube: 'YouTube',
  threads: 'Threads',
  'linkedin-page': 'LinkedIn Pages',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
  telegram: 'Telegram',
  gmb: 'Google Business Profile',
  devto: 'Dev.to',
  x: 'X',
  discord: 'Discord',
  slack: 'Slack',
  wordpress: 'WordPress',
};

// Platforms a plan includes but not yet offered (kept out of
// enabledProviders in integration.manager.ts): only a super admin sees their
// tile in Add Channel and their card in Help, and the plan cards leave them
// out, like the landing: only what a customer can connect today.
export const SOON_PLATFORMS = new Set<string>([]);

const UNLIMITED = 10000;

export const planFeatures = (tier: string): PlanFeature[] => {
  const plan = pricing[tier];
  if (!plan) {
    return [];
  }
  const list: PlanFeature[] = [];
  const channels = plan.channel || 0;

  // The channel quota belongs to the workspace, not to each person: a plan
  // with a team says so, or "15 channels, 5 people" reads as per person.
  list.push(
    channels === 1
      ? { key: 'billing_plan_channel', text: '1 channel' }
      : plan.team_members > 1
      ? {
          key: 'billing_plan_channels_team',
          text: '{{count}} channels for the whole team',
          vars: { count: channels },
        }
      : {
          key: 'billing_plan_channels',
          text: '{{count}} channels',
          vars: { count: channels },
        }
  );
  list.push({
    key: 'billing_plan_platforms',
    text: 'On {{platforms}}',
    vars: {
      platforms: [
        ...new Set(
          plan.allowedProviders
            .filter((p) => !SOON_PLATFORMS.has(p))
            .map((p) => PLATFORM_NAMES[p] || p)
        ),
      ].join(', '),
    },
  });
  list.push(
    plan.posts_per_month > UNLIMITED
      ? { key: 'billing_plan_posts_unlimited', text: 'Unlimited posts' }
      : {
          key: 'billing_plan_posts',
          text: '{{count}} posts a month',
          vars: { count: plan.posts_per_month },
        }
  );
  list.push(
    plan.team_members === 1
      ? { key: 'billing_plan_person', text: '1 person' }
      : {
          key: 'billing_plan_people',
          text: '{{count}} people',
          vars: { count: plan.team_members },
        }
  );
  if (plan.ai) {
    list.push({
      key: 'billing_plan_ai',
      text: 'AI writer, assistant and auto-complete',
    });
  }
  if (plan.image_generator) {
    list.push({
      key: 'billing_plan_images',
      text: '{{count}} AI images a month',
      vars: { count: plan.image_generation_count },
    });
  }
  if (plan.generate_videos > 0) {
    list.push({
      key: 'billing_plan_videos',
      text: '{{count}} AI videos a month',
      vars: { count: plan.generate_videos },
    });
  }
  list.push({ key: 'billing_plan_studio', text: 'Studio image editor' });
  // The media library's space, said before purchase.
  list.push({
    key: 'billing_plan_storage',
    text: '{{count}} GB media storage',
    vars: { count: plan.media_storage_gb },
  });
  if (plan.autoPost && plan.autoPostLimit > 0) {
    list.push({
      key: 'billing_plan_autopost',
      text: 'Blog to posts from {{count}} RSS feeds',
      vars: { count: plan.autoPostLimit },
    });
  }
  if (plan.public_api) {
    list.push(
      plan.webhooks >= UNLIMITED
        ? {
            key: 'billing_plan_api_unlimited',
            text: 'Public API and unlimited webhooks',
          }
        : {
            key: 'billing_plan_api',
            text: 'Public API and {{count}} webhooks',
            vars: { count: plan.webhooks },
          }
    );
  }
  return list;
};

// Plain English, for tests and anywhere without a translator.
export const planFeatureText = (f: PlanFeature) =>
  f.text.replace(/{{(\w+)}}/g, (_, k) => String(f.vars?.[k] ?? ''));
