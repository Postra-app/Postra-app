import {
  CountedPost,
  PostCap,
} from '@gitroom/nestjs-libraries/database/prisma/posts/post.cap';
import { AbilityBuilder, createMongoAbility, MongoAbility } from '@casl/ability';
import { Injectable } from '@nestjs/common';
import {
  planLimits,
  TRIAL_CHANNEL_CAP,
  channelsInUse,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { AuthorizationActions, Sections } from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';

export type AppAbility = MongoAbility<[AuthorizationActions, Sections]>;

@Injectable()
export class PermissionsService {
  constructor(
    private _subscriptionService: SubscriptionService,
    private _postsService: PostsService,
    private _integrationService: IntegrationService,
    private _webhooksService: WebhooksService,
    private _autopostService: AutopostService,
    private _organizationService: OrganizationService
  ) {}
  // `isTrailing` as the request knows it; looked up when the caller has
  // only the organisation id, so a trial is never held to the full plan.
  async getPackageOptions(orgId: string, isTrailing?: boolean) {
    const subscription =
      await this._subscriptionService.getSubscriptionByOrganizationId(orgId);

    const tier =
      subscription?.subscriptionTier ||
      // billing off => everyone is ULTIMATE (users.controller reports the
      // same); the check() short-circuit usually fires first, this aligns
      // getPackageOptions for the rare direct callers
      (!process.env.STRIPE_PUBLISHABLE_KEY ? 'ULTIMATE' : 'FREE');

    const trialing =
      isTrailing ??
      !!(await this._organizationService.getOrgById(orgId))?.isTrailing;
    const { channel, ...all } = planLimits(tier, trialing);
    return {
      subscription,
      options: {
        ...all,
        ...{ channel: tier === 'FREE' ? channel : -10 },
      },
    };
  }

  // The monthly post allowance the guard checks, for the check repeated
  // where a post is written; none while billing is off.
  async postCap(
    orgId: string,
    createdAt: Date,
    isTrailing?: boolean
  ): Promise<PostCap | undefined> {
    if (!process.env.STRIPE_PUBLISHABLE_KEY) {
      return undefined;
    }
    const { options } = await this.getPackageOptions(orgId, isTrailing);
    const subscription = await this._subscriptionService.getSubscription(orgId);
    return {
      // The month runs with Stripe's invoices; a plan Stripe
      // does not bill counts from its creation.
      anchor: subscription?.periodAnchor || subscription?.createdAt || createdAt,
      limit: options.posts_per_month,
    };
  }

  // How many more channels the plan takes, counted like the CHANNEL check
  // below; undefined while billing is off (no limit).
  async channelsLeft(orgId: string, isTrailing?: boolean) {
    if (!process.env.STRIPE_PUBLISHABLE_KEY) {
      return undefined;
    }
    const trialing =
      isTrailing ??
      !!(await this._organizationService.getOrgById(orgId))?.isTrailing;
    const { subscription, options } = await this.getPackageOptions(
      orgId,
      trialing
    );
    const used = channelsInUse(
      await this._integrationService.getIntegrationsList(orgId)
    );
    const subscriptionChannels = trialing
      ? Math.min(subscription?.totalChannels || 0, TRIAL_CHANNEL_CAP)
      : subscription?.totalChannels || 0;
    return Math.max(options.channel || 0, subscriptionChannels) - used;
  }

  // The CHANNEL check of the guard, asked again for every extra page of a
  // multi-page save (each saved page takes a slot).
  async canAddChannel(org: {
    id: string;
    createdAt: Date;
    isTrailing?: boolean;
    users?: { role: 'USER' | 'ADMIN' | 'SUPERADMIN' }[];
  }) {
    const ability = await this.check(
      org.id,
      org.createdAt,
      org.users?.[0]?.role || 'USER',
      [[AuthorizationActions.Create, Sections.CHANNEL]],
      undefined,
      !!org.isTrailing
    );
    return ability.can(AuthorizationActions.Create, Sections.CHANNEL);
  }

  async check(
    orgId: string,
    created_at: Date,
    permission: 'USER' | 'ADMIN' | 'SUPERADMIN',
    requestedPermission: Array<[AuthorizationActions, Sections]>,
    refreshChannelId?: string,
    isTrailing = false,
    isDraft = false,
    postsRequested: { posts: CountedPost[]; released?: string[] } = {
      posts: [],
    }
  ) {
    // createMongoAbility is the documented factory since CASL 6 and keeps the
    // behaviour of the old Ability class, which CASL 7 renamed to the bare
    // PureAbility (no default condition matcher).
    const { can, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

    if (
      requestedPermission.length === 0 ||
      !process.env.STRIPE_PUBLISHABLE_KEY
    ) {
      for (const [action, section] of requestedPermission) {
        // "Billing off ⇒ everyone ULTIMATE" grants FEATURE tiers only. Org
        // ROLE gates (ADMIN) must stay enforced regardless of billing — a
        // plain member is not an admin just because we're not charging. Do
        // NOT conflate feature entitlement with authority.
        if (
          section === Sections.ADMIN &&
          !['ADMIN', 'SUPERADMIN'].includes(permission)
        ) {
          continue;
        }
        can(action, section);
      }
      return build({
        detectSubjectType: (item) =>
          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-ignore
          item.constructor,
      });
    }

    const { subscription, options } = await this.getPackageOptions(
      orgId,
      isTrailing
    );
    for (const [action, section] of requestedPermission) {
      // check for the amount of channels
      if (section === Sections.CHANNEL) {
        // Refreshing an existing channel doesn't add a new one, so skip the limit check
        // but only if the channel actually belongs to this org
        // The UI names the channel by its platform id (internalId); the
        // controller then checks the platform matches (hasChannel).
        if (refreshChannelId) {
          const existingIntegration = (
            await this._integrationService.getIntegrationsList(orgId)
          ).some(
            (i) =>
              String(i.internalId) === refreshChannelId ||
              i.id === refreshChannelId
          );
          if (existingIntegration) {
            can(action, section);
            continue;
          }
        }

        const totalChannels = channelsInUse(
          await this._integrationService.getIntegrationsList(orgId)
        );

        // Trialing orgs get their tier's platforms but only
        // TRIAL_CHANNEL_CAP slots until the trial converts.
        const subscriptionChannels = isTrailing
          ? Math.min(subscription?.totalChannels || 0, TRIAL_CHANNEL_CAP)
          : subscription?.totalChannels || 0;

        if (
          (options.channel && options.channel > totalChannels) ||
          subscriptionChannels > totalChannels
        ) {
          can(action, section);
          continue;
        }
      }

      if (section === Sections.WEBHOOKS) {
        const totalWebhooks = await this._webhooksService.getTotal(orgId);
        if (totalWebhooks < options.webhooks) {
          can(AuthorizationActions.Create, section);
          continue;
        }
      }

      if (section === Sections.AUTOPOST && options.autoPost) {
        // Creating a new feed must respect the per-plan cap; editing an
        // existing feed only needs the feature flag (no new feed is added).
        if (action !== AuthorizationActions.Create) {
          can(action, section);
          continue;
        }
        const totalAutoposts = await this._autopostService.getTotal(orgId);
        if (totalAutoposts < options.autoPostLimit) {
          can(action, section);
          continue;
        }
      }

      // check for posts per month
      if (section === Sections.POSTS_PER_MONTH && isDraft) {
        can(action, section);
        continue;
      }

      if (section === Sections.POSTS_PER_MONTH) {
        const current = await this._subscriptionService.getSubscription(orgId);
        // From Stripe's billing anchor, like the AI allowance.
        const createdAt =
          current?.periodAnchor || current?.createdAt || created_at;
        if (
          !(await this._postsService.postCapReached(
            orgId,
            createdAt,
            options.posts_per_month,
            postsRequested.posts,
            postsRequested.released
          ))
        ) {
          can(action, section);
          continue;
        }
      }

      if (section === Sections.TEAM_MEMBERS) {
        // Seat cap: `team_members` counts total seats INCLUDING the owner, so a
        // fresh org already fills one seat. Allow a new invite only while the
        // active-member count is below the tier's allowance (Starter=1 ⇒ solo,
        // no invites; Pro=2 ⇒ owner+1; Business=5 ⇒ owner+4).
        const activeMembers =
          await this._organizationService.getActiveMemberCount(orgId);
        if (activeMembers < options.team_members) {
          can(action, section);
        }
        continue;
      }

      if (
        section === Sections.ADMIN &&
        ['ADMIN', 'SUPERADMIN'].includes(permission)
      ) {
        can(action, section);
        continue;
      }

      if (section === Sections.AI && options.ai) {
        can(action, section);
        continue;
      }
    }

    return build({
      detectSubjectType: (item) =>
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore
        item.constructor,
    });
  }
}
