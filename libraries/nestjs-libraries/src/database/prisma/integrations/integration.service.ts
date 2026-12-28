import { NO_PAGE_PERMISSION } from '@gitroom/nestjs-libraries/integrations/social/page.permission';
import { channelsInUse } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { META_GRAPH_API_VERSION } from '@gitroom/nestjs-libraries/integrations/social/meta.graph.version';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { AuditService } from '@gitroom/nestjs-libraries/database/prisma/audit/audit.service';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  AnalyticsData,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { Integration, Organization } from '@prisma/client';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import dayjs from 'dayjs';
import { timer } from '@gitroom/helpers/utils/timer';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { IntegrationTimeDto } from '@gitroom/nestjs-libraries/dtos/integrations/integration.time.dto';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { PlugDto } from '@gitroom/nestjs-libraries/dtos/plugs/plug.dto';
import { difference, uniqBy } from 'lodash';
import {
  isTimeZone,
  PostingTime,
} from '@gitroom/helpers/utils/posting.times';
import utc from 'dayjs/plugin/utc';
import { AutopostRepository } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.repository';
import {
  RefreshIntegrationService,
  isTransientRefreshError,
} from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { TemporalService } from 'nestjs-temporal-core';
import { afterPublishing } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import { fetch } from 'undici';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import {
  SAME_ACCOUNT_PROVIDERS,
  platformOf,
  sameAccountMessage,
} from '@gitroom/nestjs-libraries/integrations/same.account';

dayjs.extend(utc);

const ALREADY_CONNECTED_ELSEWHERE =
  'This channel is already connected to another Postra account. Disconnect it there first, then try again.';


@Injectable()
export class IntegrationService {
  private storage = UploadFactory.createStorage();
  constructor(
    private _integrationRepository: IntegrationRepository,
    private _autopostsRepository: AutopostRepository,
    private _integrationManager: IntegrationManager,
    private _notificationService: NotificationService,
    @Inject(forwardRef(() => RefreshIntegrationService))
    private _refreshIntegrationService: RefreshIntegrationService,
    private _temporalService: TemporalService,
    private _auditService: AuditService
  ) {}

  // Stops the organisation's Auto Post feeds, all of them or all but the
  // `keep` oldest running ones (a downgrade to a plan with fewer feeds).
  async changeActiveCron(orgId: string, keep = 0) {
    const data = await this._autopostsRepository.getAutoposts(orgId);
    const running = data
      .filter((f) => f.active)
      .sort((a, b) => +a.createdAt - +b.createdAt);

    for (const item of running.slice(keep)) {
      try {
        await this._temporalService.terminateWorkflow(`autopost-${item.id}`);
      } catch (err) {}
      // Stopped, so say so: the feed stayed "active" in the list while
      // nothing ran, and switching it on again looked like a no-op.
      await this._autopostsRepository.changeActive(orgId, item.id, false);
    }

    return true;
  }

  getMentions(orgId: string, platform: string, q: string) {
    return this._integrationRepository.getMentions(orgId, platform, q);
  }

  insertMentions(
    orgId: string,
    platform: string,
    mentions: { name: string; username: string; image: string }[]
  ) {
    return this._integrationRepository.insertMentions(orgId, platform, mentions);
  }

  async setTimes(
    orgId: string,
    integrationId: string,
    times: IntegrationTimeDto
  ) {
    const saved = await this._integrationRepository.setTimes(
      orgId,
      integrationId,
      times
    );
    if (!saved) {
      throw new NotFoundException('Channel not found');
    }
    return saved;
  }

  updateProviderSettings(org: string, id: string, additionalSettings: string) {
    return this._integrationRepository.updateProviderSettings(
      org,
      id,
      additionalSettings
    );
  }

  checkPreviousConnections(org: string, id: string) {
    return this._integrationRepository.checkPreviousConnections(org, id);
  }

  async createOrUpdateIntegration(
    additionalSettings:
      | {
          title: string;
          description: string;
          type: 'checkbox' | 'text' | 'textarea';
          value: any;
          regex?: string;
        }[]
      | undefined,
    oneTimeToken: boolean,
    org: string,
    name: string,
    picture: string | undefined,
    type: 'article' | 'social',
    internalId: string,
    provider: string,
    token: string,
    refreshToken = '',
    expiresIn?: number,
    username?: string,
    isBetweenSteps = false,
    refresh?: string,
    timezone?: number | string,
    customInstanceDetails?: string,
    grantedScopes?: string[],
    rootInternalId?: string
  ) {
    const existingChannel = await this._integrationRepository.findActiveByProviderIdentifier(
      provider,
      internalId
    );
    if (existingChannel && existingChannel.organizationId !== org) {
      throw new HttpException(ALREADY_CONNECTED_ELSEWHERE, HttpStatus.CONFLICT);
    }

    // Parse the hostname instead of substring-matching — a URL like
    // https://evil.com/imagedelivery.net would pass indexOf() and get
    // persisted as an external hotlink instead of re-uploaded to our storage.
    const isImageDeliveryHost = (url: string) => {
      try {
        const host = new URL(url).hostname;
        return host === 'imagedelivery.net' || host.endsWith('.imagedelivery.net');
      } catch {
        return false;
      }
    };

    let uploadedPicture: string | undefined;
    if (picture) {
      if (isImageDeliveryHost(picture)) {
        uploadedPicture = picture;
      } else {
        try {
          uploadedPicture = await this.storage.uploadSimple(picture);
        } catch (err) {
          // Download to our storage failed — do NOT persist the external
          // hotlink. Provider CDN URLs (e.g. Facebook scontent) expire/block
          // hotlinking and later 403 in the browser. Leave it undefined so the
          // UI falls back to /no-picture.jpg. The repository upsert sets picture
          // conditionally (`...(picture ? { picture } : {})`), so an existing
          // avatar is preserved on refresh rather than wiped.
          console.warn(
            `[integration] avatar download failed for provider "${provider}" - skipping picture:`,
            (err as Error)?.message
          );
          uploadedPicture = undefined;
        }
      }
    }

    this._auditService.record({
      action: 'integration.connect',
      organizationId: org,
      metadata: { provider, internalId, name },
    });

    const saved = await this._integrationRepository.createOrUpdateIntegration(
      additionalSettings,
      oneTimeToken,
      org,
      name,
      uploadedPicture,
      type,
      internalId,
      provider,
      token,
      refreshToken,
      expiresIn,
      username,
      isBetweenSteps,
      refresh,
      timezone,
      customInstanceDetails,
      grantedScopes,
      rootInternalId
    );
    await this.clearAnalyticsCache(org, saved?.id);
    return saved;
  }

  // Analytics are kept for an hour or more, empty results included, so the
  // page that asks to reconnect a channel stayed empty after the reconnect.
  // The periods are those the Analytics page offers.
  private async clearAnalyticsCache(org: string, integration?: string) {
    if (!integration) {
      return;
    }
    try {
      await ioRedis.del(
        ...[7, 30, 90].map((days) => `integration:${org}:${integration}:${days}`)
      );
    } catch {
      // The channel is connected; its old numbers expire by themselves.
    }
  }

  // A token refresh writes new tokens back onto a channel that is already
  // connected. It is not a connect: the stored avatar stays (passing it on
  // made createOrUpdateIntegration download our own copy and upload it again,
  // a new file on every refresh) and nothing goes to the audit log as
  // `integration.connect`.
  saveRefreshedTokens(
    integration: Pick<
      Integration,
      'organizationId' | 'name' | 'internalId' | 'providerIdentifier'
    >,
    oneTimeToken: boolean,
    tokens: { accessToken: string; refreshToken?: string; expiresIn?: number }
  ) {
    return this._integrationRepository.createOrUpdateIntegration(
      undefined,
      oneTimeToken,
      integration.organizationId,
      integration.name,
      undefined,
      'social',
      integration.internalId,
      integration.providerIdentifier,
      tokens.accessToken,
      tokens.refreshToken,
      tokens.expiresIn,
      undefined,
      // A refresh says nothing about the page selection: a channel still
      // waiting for its page was written back as finished and looked
      // connected, with the account id where the page id belongs
      // (upstream #2072). `refresh` leaves inBetweenSteps as stored.
      false,
      'true'
    );
  }

  // Meta echoes the offending access token back inside its error messages
  // ("Malformed access token EAA…"), and this report is printed to a console
  // whose output lands in deploy logs and SSM results. Strip anything
  // token-shaped before it gets there.
  private redactMetaToken(message: string) {
    return message.replace(/EAA[A-Za-z0-9_-]+/g, '<redacted token>');
  }

  // One-off after the grantedScopes column lands: ask Meta what each already
  // connected token actually holds. Without it every existing channel reads as
  // "no scopes" and loses first comment until someone reconnects it by hand.
  // Only ever writes grantedScopes — tokens are read, never touched.
  async backfillGrantedScopes(apply: boolean) {
    const appToken = `${process.env.FACEBOOK_APP_ID}|${process.env.FACEBOOK_APP_SECRET}`;

    if (!process.env.FACEBOOK_APP_ID || !process.env.FACEBOOK_APP_SECRET) {
      throw new Error(
        'FACEBOOK_APP_ID / FACEBOOK_APP_SECRET are required to inspect tokens'
      );
    }

    const integrations =
      await this._integrationRepository.integrationsMissingGrantedScopes([
        'facebook',
        'instagram',
      ]);

    const report: {
      id: string;
      name: string;
      provider: string;
      granted?: string[];
      canComment?: boolean;
      error?: string;
    }[] = [];

    for (const integration of integrations) {
      const row = {
        id: integration.id,
        name: integration.name,
        provider: integration.providerIdentifier,
      } as (typeof report)[number];

      try {
        // NOT /me/permissions: what we store is the Page token (Facebook) or a
        // "pageToken___userToken" pair (Instagram), and /me on a Page token
        // resolves to the Page, which has no permissions edge. debug_token
        // reports the scopes of the authorization behind any of them.
        const response = await fetch(
          `https://graph.facebook.com/${META_GRAPH_API_VERSION}/debug_token?input_token=${
            integration.token.split('___')[0]
          }&access_token=${appToken}`
        );
        const body = (await response.json()) as {
          data?: { scopes?: string[] };
          error?: { message?: string };
        };

        const granted = body?.data?.scopes;

        if (!granted) {
          row.error = this.redactMetaToken(
            body?.error?.message || 'no scopes returned'
          );
          report.push(row);
          continue;
        }

        row.granted = granted;
        // Ask the provider which scope carries first comment instead of naming
        // Facebook's: this loop also walks Instagram channels, whose scope is
        // instagram_manage_comments, and hard-coding one of them reported every
        // working Instagram channel as "not granted". The report is what we read
        // to decide which channels need a reconnect, so it has to be per-provider.
        const commentScope = this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        )?.commentScope;
        row.canComment = !commentScope || granted.includes(commentScope);

        if (apply) {
          await this._integrationRepository.setGrantedScopes(
            integration.id,
            granted
          );
        }
      } catch (err) {
        row.error = this.redactMetaToken(
          (err as Error)?.message || 'request failed'
        );
      }

      report.push(row);
    }

    return report;
  }

  async updateIntegrationGroup(org: string, id: string, group: string) {
    const updated = await this._integrationRepository.updateIntegrationGroup(
      org,
      id,
      group
    );
    if (!updated) {
      throw new NotFoundException('Channel or customer not found');
    }
    return updated;
  }

  async updateCustomName(org: string, id: string, name: string) {
    const updated = await this._integrationRepository.updateCustomName(
      org,
      id,
      name
    );
    if (!updated) {
      throw new NotFoundException('Channel not found');
    }
    return updated;
  }

  async updateOnCustomerName(org: string, id: string, name: string) {
    const updated = await this._integrationRepository.updateOnCustomerName(
      org,
      id,
      name
    );
    if (!updated) {
      throw new NotFoundException('Channel not found');
    }
    return updated;
  }

  getIntegrationsList(org: string) {
    return this._integrationRepository.getIntegrationsList(org);
  }

  /**
   * Whether the org has a live channel with this provider account. A reconnect
   * (`refresh`) skips the plan and channel-limit gates, so it is only a
   * reconnect when this is true.
   */
  /**
   * The platform account id (internalId) of the org's channel on this
   * provider, named either by its Postra id (what the public API lists) or by
   * that account id; undefined when the org has no such channel.
   */
  async channelAccountId(org: string, provider: string, ref: string) {
    const list = await this._integrationRepository.getIntegrationsList(org);
    const channel = list.find(
      (i) =>
        i.providerIdentifier === provider &&
        (i.id === ref || String(i.internalId) === String(ref))
    );
    return channel ? String(channel.internalId) : undefined;
  }

  async hasChannel(org: string, provider: string, internalId: string) {
    const list = await this._integrationRepository.getIntegrationsList(org);
    return list.some(
      (i) =>
        i.providerIdentifier === provider &&
        String(i.internalId) === String(internalId)
    );
  }

  /**
   * The provider of a live channel that already holds this account through
   * another route (Instagram through a Page and without one), or null.
   */
  async connectedThroughOtherRoute(
    org: string,
    provider: string,
    internalId: string
  ) {
    const others = SAME_ACCOUNT_PROVIDERS[provider];
    if (!others) {
      return null;
    }
    const list = await this._integrationRepository.getIntegrationsList(org);
    return (
      list.find(
        (i) =>
          others.includes(i.providerIdentifier) &&
          String(i.internalId) === String(internalId)
      )?.providerIdentifier ?? null
    );
  }

  // The duplicate check and the write, one at a time per Instagram account
  // in an organisation, whichever way it connects: the Page pick and the
  // callback without a Page for the same account at once both passed the
  // check and the org got two channels. Null when the
  // provider has no other route.
  async lockSameAccount(org: string, provider: string, internalId: string) {
    if (!SAME_ACCOUNT_PROVIDERS[provider]) {
      return null;
    }
    const key = `same-account:${org}:${platformOf(provider)}:${internalId}`;
    if ((await ioRedis.set(key, '1', 'EX', 30, 'NX')) !== 'OK') {
      throw new HttpException(
        'Another channel is being connected. Please try again.',
        409
      );
    }
    return key;
  }

  async unlockSameAccount(key: string | null) {
    if (key) {
      await ioRedis.del(key).catch((): undefined => undefined);
    }
  }

  backfillTokenEncryption(apply = true) {
    return this._integrationRepository.backfillTokenEncryption(apply);
  }

  getIntegrationForOrder(id: string, order: string, user: string, org: string) {
    return this._integrationRepository.getIntegrationForOrder(
      id,
      order,
      user,
      org
    );
  }

  updateUsername(id: string, username: string) {
    return this._integrationRepository.updateUsername(id, username);
  }

  updateNameAndUrl(id: string, name: string, url: string) {
    return this._integrationRepository.updateNameAndUrl(id, name, url);
  }

  getIntegrationById(org: string, id: string) {
    return this._integrationRepository.getIntegrationById(org, id);
  }

  replaceCommentAccess(
    org: string,
    id: string,
    expected: string | null,
    next: string
  ) {
    return this._integrationRepository.replaceCommentAccess(
      org,
      id,
      expected,
      next
    );
  }

  setCommentAccess(
    org: string,
    id: string,
    customInstanceDetails: string,
    grantedScopes?: string[]
  ) {
    return this._integrationRepository.setCommentAccess(
      org,
      id,
      customInstanceDetails,
      grantedScopes
    );
  }

  getIntegrationsByIds(org: string, ids: string[]) {
    return this._integrationRepository.getIntegrationsByIds(org, ids);
  }

  // `'outage'`: the platform was briefly down (429, 5xx, network); the
  // channel is not marked for reconnecting over it.
  async refreshToken(provider: SocialProvider, refresh: string) {
    try {
      const { refreshToken, accessToken, expiresIn } =
        await provider.refreshToken(refresh);

      if (!refreshToken || !accessToken || !expiresIn) {
        return false;
      }

      return { refreshToken, accessToken, expiresIn };
    } catch (e) {
      return isTransientRefreshError(e) ? ('outage' as const) : false;
    }
  }

  // `reason` goes into the notice the customer gets.
  async disconnectChannel(
    orgId: string,
    integration: Integration,
    reason = ''
  ) {
    this._auditService.record({
      action: 'integration.disconnect',
      organizationId: orgId,
      metadata: {
        integrationId: integration.id,
        provider: integration.providerIdentifier,
      },
    });
    await this._integrationRepository.disconnectChannel(orgId, integration.id);
    await this.informAboutRefreshError(orgId, integration, reason);
  }

  async informAboutRefreshError(
    orgId: string,
    integration: Integration,
    err = ''
  ) {
    // A provider's reason often ends with its own full stop, and the
    // sentence below adds one.
    const reason = (err || '').trim().replace(/\.+$/, '');
    await this._notificationService.inAppNotification(
      orgId,
      // The reason only in the message: a long one (the Google Workspace
      // advice) made the e-mail subject a paragraph (upstream #1884).
      `Could not refresh your ${integration.providerIdentifier} channel`,
      `Could not refresh your ${integration.providerIdentifier} channel${
        reason ? ` ${reason}` : ''
      }. Please go back to the system and connect it again ${process.env.FRONTEND_URL}/launches`,
      true,
      false,
      'info',
      'channels'
    );
  }

  async refreshNeeded(org: string, id: string) {
    return this._integrationRepository.refreshNeeded(org, id);
  }

  // Lazily verify that connected channels are still authorized. When a user
  // revokes the app on the platform side, the stored token dies but nothing
  // detects it until the next publish — so the channel still looks healthy.
  // This flags such channels (refreshNeeded -> red "!" badge) on the next
  // channel-list load. Runs fire-and-forget, is Redis-cached so it checks each
  // channel at most ~twice/hour, and only touches providers that implement
  // checkToken (others are skipped, never false-flagged).
  // A channel whose id is still the account id of the login step never had
  // its page picked: the platform rejects every post to it (upstream
  // 32a6d0e64). Read from the ids, not inBetweenSteps, so a channel that did
  // pick its page keeps publishing.
  needsPageSelection(
    integration: Pick<
      Integration,
      'providerIdentifier' | 'internalId' | 'rootInternalId'
    >
  ) {
    return (
      !!this._integrationManager.getSocialIntegration(
        integration.providerIdentifier
      )?.pageRequiredToPost &&
      !!integration.rootInternalId &&
      integration.internalId === integration.rootInternalId
    );
  }

  async checkIntegrationsHealth(org: string) {
    const list = await this._integrationRepository.getIntegrationsList(org);
    for (const integration of list) {
      if (integration.disabled || integration.refreshNeeded) {
        continue;
      }
      const provider = this._integrationManager.getSocialIntegration(
        integration.providerIdentifier
      );
      const checkToken = provider?.checkToken?.bind(provider);
      if (!checkToken) {
        continue;
      }
      const cacheKey = `health-check:${integration.id}`;
      if (await ioRedis.get(cacheKey)) {
        continue;
      }
      await ioRedis.set(cacheKey, '1', 'EX', 1800);
      try {
        const alive = await checkToken(
          AuthService.decryptIntegrationToken(integration.token),
          integration.internalId
        );
        if (!alive) {
          // Tell the customer, like a failed token refresh does: the red "!"
          // only shows to someone looking at the channel list, and scheduled
          // posts on this channel will fail until it is connected again.
          // Only when this check flagged it, so a flagged channel is told once.
          const flagged = await this._integrationRepository.refreshNeeded(
            org,
            integration.id
          );
          if (flagged) {
            await this.informAboutRefreshError(org, integration as Integration);
          }
        }
      } catch {
        // Never flag a channel on an unexpected error.
      }
    }
  }

  async setBetweenRefreshSteps(id: string) {
    return this._integrationRepository.setBetweenRefreshSteps(id);
  }

  /**
   * Refresh every channel whose token is due.
   *
   * The failure branch used to `return`, not `continue`, so one expired
   * channel anywhere in the list silently skipped the refresh of every channel
   * after it — and printed nothing, so the operator assumed they had all been
   * refreshed. This is the manual rescue path for expired tokens, which means
   * it failed at exactly the moment it was needed.
   *
   * Returns a per-channel outcome so a partial run is visible.
   */
  async refreshTokens(apply = true) {
    const integrations = await this._integrationRepository.needsToBeRefreshed();
    const refreshed: Array<{
      id: string;
      name: string;
      provider: string;
      expiredFor?: number;
      scheduled?: boolean;
    }> = [];
    const failed: Array<{ id: string; name: string; provider: string }> = [];

    for (const integration of integrations) {
      const provider0 = this._integrationManager.getSocialIntegration(
        integration.providerIdentifier
      );
      // `needsToBeRefreshed` selects tokenExpiration <= now + 24h, which for a
      // provider whose access token lives an hour (YouTube) or a day (TikTok)
      // is the permanent steady state, not a problem. Reported separately, so
      // "3 channels due" stops reading as an incident: what an operator has to
      // act on is a token that is *already* expired on a channel no scheduled
      // workflow watches.
      const expiration = integration.tokenExpiration
        ? new Date(integration.tokenExpiration).getTime()
        : null;
      const expiredFor = expiration
        ? Math.max(0, Math.round((Date.now() - expiration) / 1000))
        : 0;

      const describe = {
        id: integration.id,
        name: integration.name,
        provider: integration.providerIdentifier,
        expiredFor,
        // refreshCron is what puts a channel under refreshTokenWorkflow, which
        // is started once, at connect time. Without it, the only refresh is the
        // reactive one on a 401 during publishing — by design for short-lived
        // tokens, but it means an idle channel stays stale until someone posts.
        scheduled: !!provider0?.refreshCron,
      };

      const provider = provider0;

      // Facebook and Instagram page tokens cannot be refreshed and do not
      // expire on their stored date: a refresh here returned no token and
      // flagged a healthy channel for reconnection.
      if (provider?.noRefreshBeforeCall) {
        continue;
      }

      if (!apply) {
        refreshed.push(describe);
        continue;
      }

      const data = await this.refreshToken(provider, integration.refreshToken!);

      if (data === 'outage') {
        failed.push(describe);
        continue;
      }

      if (!data) {
        const flagged = await this._integrationRepository.refreshNeeded(
          integration.organizationId,
          integration.id
        );
        if (flagged) {
          await this.informAboutRefreshError(
            integration.organizationId,
            integration
          );
        }
        failed.push(describe);
        continue;
      }

      const { refreshToken, accessToken, expiresIn } = data;

      await this.saveRefreshedTokens(integration, !!provider.oneTimeToken, {
        accessToken,
        refreshToken,
        expiresIn,
      });

      refreshed.push(describe);
    }

    return { total: integrations.length, refreshed, failed };
  }

  async disableChannel(org: string, id: string) {
    const { count } = await this._integrationRepository.disableChannel(org, id);
    if (!count) {
      throw new NotFoundException('Channel not found');
    }
  }

  async enableChannel(org: string, totalChannels: number, id: string) {
    // Counted and switched on one at a time per organisation: two requests
    // at once both saw a free slot and both enabled.
    const lock = `channels-enable:${org}`;
    if ((await ioRedis.set(lock, '1', 'EX', 15, 'NX')) !== 'OK') {
      throw new HttpException(
        'Another channel is being switched on. Please try again.',
        409
      );
    }
    try {
      const inUse = channelsInUse(
        await this._integrationRepository.getIntegrationsList(org)
      );
      if (!!process.env.STRIPE_PUBLISHABLE_KEY && inUse >= totalChannels) {
        throw new HttpException('You have reached the maximum number of channels', 402);
      }

      const { count } = await this._integrationRepository.enableChannel(org, id);
      if (!count) {
        throw new NotFoundException('Channel not found');
      }
    } finally {
      await ioRedis.del(lock).catch((): undefined => undefined);
    }
  }

  async getPostsForChannel(org: string, id: string) {
    return this._integrationRepository.getPostsForChannel(org, id);
  }

  async deleteChannel(org: string, id: string) {
    const { count } = await this._integrationRepository.deleteChannel(org, id);
    if (!count) {
      throw new NotFoundException('Channel not found');
    }
    this._auditService.record({
      action: 'integration.disconnect',
      organizationId: org,
      metadata: { integrationId: id, deleted: true },
    });
    return { deleted: true };
  }

  // Switches channels on in bulk under the same per-organisation lock as
  // connecting a channel and enabling one by hand: `decide` sees the list as
  // it is inside the lock, so a channel connected meanwhile is counted (a
  // webhook re-enabling three while a fourth connected left four on a plan
  // of three). Waits a few seconds for the lock, then throws so the caller's
  // webhook is retried.
  async enableChannelsUnderLock(
    org: string,
    decide: (
      channels: Awaited<ReturnType<IntegrationRepository['getIntegrationsList']>>
    ) => string[]
  ): Promise<string[]> {
    const lock = `channels-enable:${org}`;
    for (let attempt = 0; ; attempt++) {
      if ((await ioRedis.set(lock, '1', 'EX', 15, 'NX')) === 'OK') break;
      if (attempt >= 20) {
        throw new Error(`channels-enable lock busy for ${org}`);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    try {
      const ids = decide(
        await this._integrationRepository.getIntegrationsList(org)
      );
      if (ids.length) {
        await this._integrationRepository.enableChannels(org, ids);
      }
      return ids;
    } finally {
      await ioRedis.del(lock).catch((): undefined => undefined);
    }
  }

  async disableIntegrations(org: string, totalChannels: number) {
    return this._integrationRepository.disableIntegrations(org, totalChannels);
  }

  async checkForDeletedOnceAndUpdate(org: string, page: string) {
    return this._integrationRepository.checkForDeletedOnceAndUpdate(org, page);
  }

  // Several pages of one login (providers with multiAdd). The login's row
  // takes the first page that is not a channel yet and is saved last; every
  // other page gets a copy of that row, made and saved one by one while the
  // row still holds the login's token. A page that is already a live channel
  // is a reconnect: its save updates that channel and drops the copy, so it
  // takes no slot. A page that fails leaves the others saved.
  async saveProviderPages(
    org: string,
    id: string,
    allPages: any[],
    canAddChannel: () => Promise<boolean>
  ) {
    if (allPages.length > 100) {
      throw new HttpException('Too many pages selected', HttpStatus.BAD_REQUEST);
    }
    const pages = allPages.filter(
      (page, index) =>
        allPages.findIndex((p) => JSON.stringify(p) === JSON.stringify(page)) ===
        index
    );
    if (!pages.length) {
      throw new HttpException('Invalid request', HttpStatus.BAD_REQUEST);
    }

    const getIntegration = await this._integrationRepository.getIntegrationById(
      org,
      id
    );
    if (!getIntegration) {
      throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);
    }
    const provider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );
    if (
      !provider?.multiAdd ||
      !provider.fetchPageInformation ||
      !getIntegration.inBetweenSteps ||
      !this.needsPageSelection(getIntegration)
    ) {
      throw new HttpException('Invalid request', HttpStatus.BAD_REQUEST);
    }

    // One page at a time: the platform rate-limits the login's token.
    const connected: boolean[] = [];
    const loaded: boolean[] = [];
    for (const page of pages) {
      try {
        const information = await provider.fetchPageInformation(
          getIntegration.token,
          page
        );
        const existing = information?.id
          ? await this._integrationRepository.findLiveChannel(
              org,
              getIntegration.providerIdentifier,
              String(information.id)
            )
          : null;
        // A switched-off channel holds no slot (channelsInUse), so turning
        // it back on through a re-add needs one.
        loaded.push(!!information?.id);
        connected.push(!!existing && !existing.disabled);
      } catch {
        loaded.push(false);
        connected.push(false);
      }
    }

    const firstNew = loaded.findIndex((ok, i) => ok && !connected[i]);
    const own = firstNew > -1 ? firstNew : Math.max(0, loaded.indexOf(true));
    const failed: { index: number; error: string }[] = [];
    const fail = (index: number, err: unknown) =>
      failed.push({
        index,
        error: err instanceof HttpException ? err.message : 'Could not add page',
      });

    for (let i = 0; i < pages.length; i++) {
      if (i === own) {
        continue;
      }
      let copy: { id: string } | null = null;
      try {
        if (connected[i]) {
          copy = await this._integrationRepository.copyInBetweenIntegration(
            org,
            id
          );
        } else {
          // A new page takes a slot: the check and the row that holds the
          // slot are made under the lock every other way of adding or
          // switching on a channel takes, so two saves cannot both see the
          // last free slot. The copy counts as a channel from here on.
          const lock = await this.takeChannelSlotLock(org);
          if (!lock) {
            failed.push({
              index: i,
              error: 'Another channel is being connected. Please try again.',
            });
            continue;
          }
          try {
            if (!(await canAddChannel())) {
              failed.push({
                index: i,
                error: 'The channel limit of your plan was reached',
              });
              continue;
            }
            copy = await this._integrationRepository.copyInBetweenIntegration(
              org,
              id
            );
          } finally {
            await ioRedis.del(lock).catch((): undefined => undefined);
          }
        }
        if (!copy) {
          fail(i, null);
          continue;
        }
        await this.saveProviderPage(org, copy.id, pages[i]);
      } catch (err) {
        if (copy) {
          await this._integrationRepository
            .removeInBetweenIntegration(org, copy.id)
            .catch((): null => null);
        }
        fail(i, err);
      }
    }

    try {
      await this.saveProviderPage(org, id, pages[own]);
    } catch (err) {
      fail(own, err);
    }

    return { success: !failed.length, saved: pages.length - failed.length, failed };
  }

  // `channels-enable:<org>` is the lock of the channel cap (the sign-in
  // callback and switching a channel on take it too). Waits a moment for
  // another save to finish; undefined when it does not.
  async takeChannelSlotLock(org: string, attempts = 5) {
    const key = `channels-enable:${org}`;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if ((await ioRedis.set(key, '1', 'EX', 15, 'NX')) === 'OK') {
        return key;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return undefined;
  }

  async saveProviderPage(org: string, id: string, data: any) {
    const getIntegration = await this._integrationRepository.getIntegrationById(
      org,
      id
    );
    if (!getIntegration) {
      throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);
    }
    if (!getIntegration.inBetweenSteps) {
      throw new HttpException('Invalid request', HttpStatus.BAD_REQUEST);
    }

    const provider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );

    if (!provider.fetchPageInformation) {
      throw new HttpException(
        'Provider does not support page selection',
        HttpStatus.BAD_REQUEST
      );
    }

    const getIntegrationInformation = await provider
      .fetchPageInformation(getIntegration.token, data)
      .catch((err: Error) => {
        // The one refusal with a reason the customer can act on: without
        // this it left as a 500 and the window said "Internal server error".
        if (err?.message === NO_PAGE_PERMISSION) {
          throw new HttpException(NO_PAGE_PERMISSION, HttpStatus.BAD_REQUEST);
        }
        throw err;
      });

    // A page the login cannot read comes back without an id; it was saved
    // as internal id "undefined".
    if (!getIntegrationInformation?.id) {
      throw new HttpException(
        'This page could not be loaded, please try again',
        HttpStatus.BAD_REQUEST
      );
    }

    // Instagram through a Page only learns the account id here.
    const accountLock = await this.lockSameAccount(
      org,
      getIntegration.providerIdentifier,
      String(getIntegrationInformation.id)
    );
    try {
      // The page (or Instagram account) is only known here: the callback
      // checked the person's own id, so a page live in another organisation
      // was connected a second time.
      const elsewhere =
        await this._integrationRepository.findActiveByProviderIdentifier(
          getIntegration.providerIdentifier,
          String(getIntegrationInformation.id)
        );
      if (elsewhere && elsewhere.organizationId !== org) {
        throw new HttpException(ALREADY_CONNECTED_ELSEWHERE, HttpStatus.CONFLICT);
      }

      const other = await this.connectedThroughOtherRoute(
        org,
        getIntegration.providerIdentifier,
        String(getIntegrationInformation.id)
      );
      if (other) {
        throw new HttpException(sameAccountMessage(other), HttpStatus.CONFLICT);
      }

      await this.checkForDeletedOnceAndUpdate(
        org,
        String(getIntegrationInformation.id)
      );
      await this._integrationRepository.updateIntegration(id, {
        picture: getIntegrationInformation.picture,
        internalId: String(getIntegrationInformation.id),
        organizationId: org,
        name: getIntegrationInformation.name,
        inBetweenSteps: false,
        token: getIntegrationInformation.access_token,
        profile: getIntegrationInformation.username,
      });
    } finally {
      await this.unlockSameAccount(accountLock);
    }

    return { success: true };
  }

  async checkAnalytics(
    org: Organization,
    integration: string,
    date: string,
    forceRefresh = false
  ): Promise<AnalyticsData[]> {
    const getIntegration = await this.getIntegrationById(org.id, integration);

    if (!getIntegration) {
      throw new NotFoundException('Channel not found');
    }

    if (getIntegration.type !== 'social') {
      return [];
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );

    if (
      (dayjs(getIntegration?.tokenExpiration).isBefore(dayjs()) &&
        !integrationProvider.noRefreshBeforeCall) ||
      forceRefresh
    ) {
      const data = await this._refreshIntegrationService.refreshForRead(
        getIntegration
      );
      if (!data) {
        return [];
      }

      const { accessToken } = data;

      if (accessToken) {
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        await this.disconnectChannel(org.id, getIntegration);
        return [];
      }
    }

    // Days to load. The public API passes `date` through as given, so a
    // missing or bad value asked the provider for NaN days and cached that
    // under "undefined" (upstream 96b78476; the app always sends 7+).
    const days = Number(date) > 0 ? Number(date) : 7;
    const getIntegrationData = await ioRedis.get(
      `integration:${org.id}:${integration}:${days}`
    );
    if (getIntegrationData) {
      return JSON.parse(getIntegrationData);
    }

    if (integrationProvider.analytics) {
      try {
        const loadAnalytics = await integrationProvider.analytics(
          getIntegration.internalId,
          getIntegration.token,
          days
        );
        await ioRedis.set(
          `integration:${org.id}:${integration}:${days}`,
          JSON.stringify(loadAnalytics),
          'EX',
          !process.env.NODE_ENV || process.env.NODE_ENV === 'development'
            ? 1
            : integrationProvider.analyticsCacheSeconds ?? 3600
        );
        return loadAnalytics;
      } catch (e) {
        // Retry once after a token refresh; a second RefreshToken means the
        // refresh didn't help — recursing again would loop forever.
        if (e instanceof RefreshToken && !forceRefresh) {
          return this.checkAnalytics(org, integration, date, true);
        }
      }
    }

    return [];
  }

  customers(orgId: string) {
    return this._integrationRepository.customers(orgId);
  }

  getPlugsByIntegrationId(org: string, integrationId: string) {
    return this._integrationRepository.getPlugsByIntegrationId(
      org,
      integrationId
    );
  }

  async processInternalPlug(
    data: {
      post: string;
      originalIntegration: string;
      integration: string;
      plugName: string;
      orgId: string;
      delay: number;
      information: any;
    },
    forceRefresh = false
  ): Promise<any> {
    const originalIntegration =
      await this._integrationRepository.getIntegrationById(
        data.orgId,
        data.originalIntegration
      );

    const getIntegration = await this._integrationRepository.getIntegrationById(
      data.orgId,
      data.integration
    );

    if (!getIntegration || !originalIntegration) {
      return;
    }

    const getAllInternalPlugs = this._integrationManager
      .getInternalPlugs(getIntegration.providerIdentifier)
      .internalPlugs.find((p: any) => p.identifier === data.plugName);

    if (!getAllInternalPlugs) {
      return;
    }

    const getSocialIntegration = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );

    // A plug comments or reposts in public. Once its request may have
    // reached the platform (the provider marks that moment, the way a
    // publish does: temporal.heartbeat.ts), an error with no verdict (a lost
    // answer, a timeout) leaves the outcome unknown, and running it again
    // could put a second comment under the post: it used to be tried up to
    // 15 times. Such an error is not retried; one from before that moment
    // (reading the likes, signing in) still is.
    try {
      // @ts-ignore
      await getSocialIntegration?.[getAllInternalPlugs.methodName]?.(
        getIntegration,
        originalIntegration,
        data.post,
        data.information
      );
    } catch (err) {
      throw afterPublishing(err);
    }

    return;
  }

  async processPlugs(data: {
    plugId: string;
    postId: string;
    delay: number;
    totalRuns: number;
    currentRun: number;
  }) {
    const getPlugById = await this._integrationRepository.getPlug(data.plugId);
    // Switched off, or its channel disabled or removed, after the post went
    // out: the scheduled comment or repost still ran. `true` ends
    // the plug's runs.
    if (
      !getPlugById ||
      !getPlugById.activated ||
      getPlugById.integration?.disabled ||
      getPlugById.integration?.deletedAt
    ) {
      return true;
    }

    const integration = this._integrationManager.getSocialIntegration(
      getPlugById.integration.providerIdentifier
    );

    // Same guard as processInternalPlug: this may comment or repost.
    let process: unknown;
    try {
      // @ts-ignore
      process = await integration[getPlugById.plugFunction](
        getPlugById.integration,
        data.postId,
        JSON.parse(getPlugById.data).reduce((all: any, current: any) => {
          all[current.name] = current.value;
          return all;
        }, {})
      );
    } catch (err) {
      throw afterPublishing(err);
    }

    if (process) {
      return true;
    }

    if (data.totalRuns === data.currentRun) {
      return true;
    }

    return false;
  }

  async createOrUpdatePlug(
    orgId: string,
    integrationId: string,
    body: PlugDto
  ) {
    // The plug row is keyed on (plugFunction, integrationId) only. Without
    // this check another org could create it first on someone else's channel:
    // it never runs (plugs are loaded with the channel owner's org), but it
    // blocks the owner from setting that plug up — a 500 for them.
    const [integration] =
      await this._integrationRepository.getIntegrationsByIds(orgId, [
        integrationId,
      ]);
    if (!integration) {
      throw new NotFoundException('Channel not found');
    }

    const { activated } = await this._integrationRepository.createOrUpdatePlug(
      orgId,
      integrationId,
      body
    );

    return {
      activated,
    };
  }

  async changePlugActivation(orgId: string, plugId: string, status: boolean) {
    const changed = await this._integrationRepository.changePlugActivation(
      orgId,
      plugId,
      status
    );
    if (!changed) {
      throw new NotFoundException('Plug not found');
    }

    return { id: plugId };
  }

  async getPlugs(orgId: string, integrationId: string) {
    return this._integrationRepository.getPlugs(orgId, integrationId);
  }

  async loadExisingData(
    methodName: string,
    integrationId: string,
    id: string[]
  ) {
    const exisingData = await this._integrationRepository.loadExisingData(
      methodName,
      integrationId,
      id
    );
    const loadOnlyIds = exisingData.map((p) => p.value);
    return difference(id, loadOnlyIds);
  }

  async findFreeDateTime(
    orgId: string,
    integrationsId?: string
  ): Promise<PostingTime[]> {
    const findTimes = await this._integrationRepository.getPostingTimes(
      orgId,
      integrationsId
    );
    return uniqBy(
      findTimes.flatMap((current: { postingTimes: string }) =>
        (JSON.parse(current.postingTimes) as PostingTime[]).map(
          ({ time, tz }) => (isTimeZone(tz) ? { time, tz } : { time })
        )
      ),
      ({ time, tz }) => `${time}|${tz || ''}`
    );
  }

}
