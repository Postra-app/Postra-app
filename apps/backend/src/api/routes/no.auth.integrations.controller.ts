import { Throttle } from '@nestjs/throttler';
import { fetch } from 'undici';
import { ssrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { withoutProviderTokens } from '@gitroom/backend/api/routes/integrations.controller';
import { isMobileSessionRevoked } from '@gitroom/nestjs-libraries/redis/mobile-session';
import { isSafePublicHttpsUrl } from '@gitroom/nestjs-libraries/dtos/webhooks/webhook.url.validator';
import {
  Body,
  Controller,
  Get,
  HttpException,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import {
  markFeatureActor,
  markFeatureFlow,
  markFeatureOutcome,
} from '@gitroom/backend/metrics/feature-events.interceptor';
import { randomBytes } from 'crypto';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { ConnectIntegrationDto } from '@gitroom/nestjs-libraries/dtos/integrations/connect.integration.dto';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import { ApiTags } from '@nestjs/swagger';
import { NotEnoughScopesFilter } from '@gitroom/nestjs-libraries/integrations/integration.missing.scopes';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { AuthTokenDetails } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { NotEnoughScopes } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { sameAccountMessage } from '@gitroom/nestjs-libraries/integrations/same.account';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import {
  channelLimitFor,
  pricing,
  channelsInUse,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

// The native app's URL scheme, registered in the app's app.json. The
// callback page is allowed to hand an OAuth return back to this scheme and no
// other.
const APP_SCHEME = 'postra';

// The browser that followed an invite link carries this cookie back to the
// OAuth callback; see followInvite.
const INVITE_COOKIE = 'postra_invite';

type StoredInvite = { url: string; state?: string; provider?: string };

// Invites minted before the state was stored hold the bare provider URL.
const readInvite = async (token: string): Promise<StoredInvite | null> => {
  const raw = token ? await ioRedis.get(`invite:${token}`) : null;
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return { url: raw };
  }
};

const originOf = (url?: string) => {
  try {
    return new URL(String(url)).origin;
  } catch {
    return null;
  }
};

// The invitee's cookie is what lets a connection finish without a member's
// session, and the reason given for trusting it is that they came through
// our page, which names the organisation they are connecting to. This
// address is a plain link, though: sent to someone directly, it set the
// cookie and went on to the platform, which gives a person who has already
// authorised Postra straight back with a code. Their channel was then
// connected to the sender's organisation without the page ever being seen.
// So it only works as the invite page's own "Continue".
export const cameFromInvitePage = (req: Request) => {
  const app = originOf(process.env.FRONTEND_URL);
  let from: URL;
  try {
    from = new URL(String(req.headers?.referer || ''));
  } catch {
    return false;
  }
  if (!app || from.origin !== app) {
    return false;
  }
  if (from.pathname.startsWith('/connect/')) {
    return true;
  }
  // With the API on another origin than the app (development), the browser
  // names only the origin it came from.
  return (
    from.pathname === '/' &&
    originOf(process.env.NEXT_PUBLIC_BACKEND_URL) !== app
  );
};

@ApiTags('Integrations')
@Controller('/integrations')
export class NoAuthIntegrationsController {
  constructor(
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _organizationService: OrganizationService,
    private _subscriptionService: SubscriptionService,
    private _permissionsService: PermissionsService
  ) {}

  @Get('/')
  getIntegrations() {
    return this._integrationManager.getAllIntegrations();
  }

  /**
   * Says whether an invite token is still valid, and who sent it. Necessarily
   * public: the person following an invite link is a client of the customer,
   * has no Postra account and no session. The organisation's name is the one
   * thing the page shows them before they hand over their account — an invite
   * is "connect your channel to <them>", and they should see who <them> is.
   * The provider URL is not returned: only followInvite hands it out, because
   * only it binds the browser to the flow.
   */
  @Get('/invite/:token')
  async getInvite(@Param('token') token: string) {
    const invite = await readInvite(token);
    if (!invite) {
      return { err: true };
    }

    const orgId = invite.state
      ? await ioRedis.get(`organization:${invite.state}`)
      : null;
    const org = orgId ? await this._organizationService.getOrgById(orgId) : null;

    return { valid: true, organization: org?.name || null };
  }

  /**
   * ⛔ Why this exists. The OAuth callback below refuses a completion without a
   * signed-in member of the target organisation — the guard against an
   * attacker minting a `state` for their own org and getting a victim to
   * consent at the provider. An invited client has no account at all, so every
   * invite ended in `401 "You must be signed in to connect a channel"` after
   * the client had already consented (measured on production 2026-10-01).
   *
   * The two cases look the same to the provider; what differs is that an
   * invitee came through our page, which names the inviting organisation. So
   * the invite's "Continue" lands here: a fresh nonce goes into an httpOnly
   * cookie in this browser and into Redis against the flow's `state`, and the
   * browser is sent on to the provider. The callback accepts a sessionless
   * completion only when the cookie it carries matches — once. Whoever lifts
   * the provider URL out of this redirect and forwards it gets nothing: the
   * cookie stays in their own browser.
   */
  @Get('/invite/:token/go')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  async followInvite(
    @Param('token') token: string,
    @Query('provider') provider: string,
    @Req() req: Request,
    @Res() res: Response
  ) {
    const invite = await readInvite(token);
    // Back to the invite page: it says an expired link has expired, and it
    // is where a link that did not come from it has to start.
    if (!invite || !cameFromInvitePage(req)) {
      const name = /^[a-z0-9-]{1,40}$/.test(provider || '') ? provider : 'channel';
      return res.redirect(
        302,
        `${process.env.FRONTEND_URL}/connect/${name}/${encodeURIComponent(token)}`
      );
    }

    if (invite.state) {
      const nonce = randomBytes(32).toString('hex');
      await ioRedis.set(`invited:${invite.state}`, nonce, 'EX', 3600);
      res.cookie(INVITE_COOKIE, nonce, {
        path: '/',
        maxAge: 3600 * 1000,
        ...(!process.env.NOT_SECURED
          ? { secure: true, httpOnly: true, sameSite: 'lax' as const }
          : {}),
      });
    }

    return res.redirect(302, invite.url);
  }

  /**
   * Tells the OAuth callback page whether this flow was started by the native
   * app, and where to hand it back.
   *
   * ⛔ Why this exists. The provider always redirects the *browser*
   * to `app.postra.co.uk/integrations/social/:provider`, and that page then calls
   * `POST /social-connect/:provider`. On a phone the browser has no Postra
   * session — the app signs in with a token in secure storage, not a cookie —
   * so the callback hit the session gate below and answered
   * `401 "You must be signed in to connect a channel"`. The gate is correct and
   * must not be relaxed: without it an attacker mints a `state` for their own
   * org and has a victim's channel connected into it. What was missing is a way
   * for the app to finish the exchange itself, with the token it already holds.
   *
   * So the page asks here first. For a browser-started flow nothing changes.
   * For an app-started one it bounces `state` and `code` back over the app's
   * own scheme and stops — the app then POSTs the callback with its `auth`
   * header and passes the same gate legitimately.
   *
   * Public by necessity (the browser has no session) and deliberately thin: it
   * reads one Redis key, consumes nothing, and answers about a value the app
   * supplied itself. `state` stays single-use — this route does not spend it.
   */
  @Get('/social-connect/:integration/handoff')
  async getConnectHandoff(
    @Query('state') state: string,
    @Query('error') error?: string,
    @Req() req?: Request
  ) {
    const answer = await this.connectHandoff(state);
    await this.markConnectReturn(req, state, error, answer);
    return answer;
  }

  /**
   * The callback page asks here first on every return from a platform, so
   * this is where "the customer came back" is recorded (the feature
   * `channels.connect.return`): for which organisation, and whether the
   * platform sent them back with a refusal (`access_denied` when they
   * pressed Cancel). A start with no return is somebody who stopped on the
   * platform's own sign-in page. Only the platform's error code is kept,
   * never its description.
   */
  private async markConnectReturn(
    req: Request | undefined,
    state: string,
    error: string | undefined,
    answer: { handoff: boolean; connected?: boolean }
  ) {
    if (!req) return;
    if (!state || typeof state !== 'string') {
      markFeatureOutcome(req, 'rejected', 'NO_STATE');
      return;
    }
    markFeatureFlow(req, state);
    const organizationId = await ioRedis.get(`organization:${state}`);
    if (organizationId) {
      markFeatureActor(req, {
        organizationId,
        ...(answer.handoff ? { client: 'mobile' as const } : {}),
      });
    }
    if (typeof error === 'string' && error) {
      markFeatureOutcome(
        req,
        'rejected',
        error.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 60)
      );
    } else if (!organizationId && !answer.connected) {
      markFeatureOutcome(req, 'rejected', 'STATE_EXPIRED');
    }
  }

  private async connectHandoff(state: string) {
    const noHandoff = { handoff: false };
    if (!state) {
      return noHandoff;
    }

    const redirectUrl = await ioRedis.get(`redirect:${state}`);
    if (!redirectUrl) {
      // The app finished this flow already, and the consent tab it opened
      // was left behind (the app was not running to close it). Going back to
      // the tab said "Could not add provider" for a channel that was
      // connected. It only says a state the caller holds is spent.
      if (await ioRedis.get(`connected:${state}`)) {
        return { handoff: false, connected: true };
      }
      return noHandoff;
    }

    // Only ever hand off to our own app. `redirectUrl` arrives from an
    // authenticated caller, so it cannot be aimed at someone else's account —
    // but an allowlist keeps the callback page from being turned into a
    // redirector for any scheme a caller can think of.
    if (!redirectUrl.startsWith(`${APP_SCHEME}://`)) {
      return noHandoff;
    }

    return { handoff: true, url: redirectUrl };
  }

  @Post('/social-connect/:integration')
  @CheckPolicies([AuthorizationActions.Create, Sections.CHANNEL])
  @UseFilters(new NotEnoughScopesFilter())
  @Throttle({ default: { ttl: 300_000, limit: 30 } })
  async connectSocialMedia(
    @Param('integration') integration: string,
    @Body() body: ConnectIntegrationDto,
    @Req() req: Request
  ) {
    // One line per outcome, so a refused connection can be explained from the
    // logs: the status and our own message, never the code, token or state.
    const via = body?.sdkToken ? 'sdk' : 'code';
    const name = /^[a-z0-9-]{1,40}$/.test(integration) ? integration : 'invalid';
    try {
      const result = await this.finishSocialConnect(integration, body, req);
      Logger.log(`[connect] ${name} via ${via}: connected`);
      return result;
    } catch (err) {
      const status =
        err instanceof HttpException
          ? err.getStatus()
          : err instanceof NotEnoughScopes
          ? 409
          : 500;
      const reason =
        err instanceof HttpException || err instanceof NotEnoughScopes
          ? String((err as { message?: string }).message).slice(0, 160)
          : (err as Error)?.constructor?.name || 'Error';
      Logger.warn(`[connect] ${name} via ${via}: refused ${status} ${reason}`);
      throw err;
    }
  }

  private async finishSocialConnect(
    integration: string,
    body: ConnectIntegrationDto,
    req: Request
  ) {
    if (
      !this._integrationManager
        .getAllowedSocialsIntegrations()
        .includes(integration)
    ) {
      throw new BadRequestException('Integration not allowed');
    }

    const integrationProvider =
      this._integrationManager.getSocialIntegration(integration);

    // A token from the platform's mobile SDK replaces the code only where the
    // provider knows how to verify one; the state and every check below stay.
    if (body.sdkToken && !integrationProvider.authenticateSdkToken) {
      throw new BadRequestException(
        'This platform cannot be connected with app sign-in'
      );
    }

    const getCodeVerifier = integrationProvider.customFields
      ? 'none'
      : await ioRedis.get(`login:${body.state}`);
    // The state key is single-use (deleted below before authenticate), so a
    // refresh/re-POST of the callback lands here — a clean 400, not a 500.
    if (!getCodeVerifier) {
      throw new HttpException(
        'This connection attempt has expired. Please start adding the channel again.',
        400
      );
    }

    const organization = await ioRedis.get(`organization:${body.state}`);
    if (!organization) {
      throw new HttpException(
        'This connection attempt has expired. Please start adding the channel again.',
        400
      );
    }
    // An attempt finishes on the platform it was started for: the plan and the
    // availability of that platform were checked at the start. A state from
    // before this key existed has none.
    const startedFor = await ioRedis.get(`platform:${body.state}`);
    if (startedFor && startedFor !== integration) {
      throw new HttpException(
        'This connection attempt has expired. Please start adding the channel again.',
        400
      );
    }
    // This route has no session middleware, so the recorded use had no
    // account at all: say whose attempt this is, refused or not.
    markFeatureActor(req, { organizationId: organization });
    markFeatureFlow(req, body.state);

    // SECURITY: this route is unauthenticated by design (the OAuth provider
    // redirects the browser here), so the target org comes from Redis keyed by
    // `state`. Without binding the callback to the completing session, an
    // attacker could mint a `state` for their own org, send the provider's
    // authorize URL to a victim, and have the victim's channel connected into
    // the attacker's org (login-CSRF / channel hijack). Require an authenticated
    // session and verify it is a member of the org the channel connects to —
    // the victim is not a member of the attacker's org, so the flow is rejected.
    // An invitee whose browser came through followInvite for this very state
    // may finish without being a member — with or without a Postra account of
    // their own — and only once. Everyone else needs a member's session.
    // Who finished the connection, when it was a member: the extension token
    // below is bound to them.
    let connectedBy: { id: string; tokenVersion: number } | undefined;
    const inviteNonce = req.cookies?.[INVITE_COOKIE];
    const invited =
      !!inviteNonce &&
      inviteNonce === (await ioRedis.get(`invited:${body.state}`));
    if (invited) {
      await ioRedis.del(`invited:${body.state}`);
    } else {
      const authToken = (req.headers.auth as string) || req.cookies?.auth;
      let sessionUser: {
        id?: string;
        tokenVersion?: number;
        sid?: string;
        purpose?: string;
        expires?: string;
      } | null = null;
      try {
        sessionUser = authToken
          ? (AuthService.verifyJWT(authToken) as typeof sessionUser)
          : null;
      } catch {
        sessionUser = null;
      }
      // This route sits outside AuthMiddleware, so it checks what the
      // middleware does: a signature alone let a logged-out, revoked or
      // suspended session (and a link from a mail) finish a connection.
      if (
        !sessionUser?.id ||
        sessionUser.purpose ||
        sessionUser.expires ||
        (sessionUser.sid && (await isMobileSessionRevoked(sessionUser.sid)))
      ) {
        throw new HttpException(
          'You must be signed in to connect a channel',
          401
        );
      }
      const membership = await this._organizationService.getSessionMembership(
        sessionUser.id,
        organization,
        sessionUser.tokenVersion ?? 0
      );
      if (!membership) {
        throw new HttpException(
          'This connection does not belong to your organization',
          403
        );
      }
      connectedBy = {
        id: sessionUser.id,
        tokenVersion: sessionUser.tokenVersion ?? 0,
      };
      markFeatureActor(req, { userId: sessionUser.id });
    }

    const org = await this._organizationService.getOrgById(organization);

    if (!integrationProvider.customFields) {
      await ioRedis.del(`login:${body.state}`);
    }

    const details = integrationProvider.externalUrl ||
      integrationProvider.registerOnServer
      ? await ioRedis.get(`external:${body.state}`)
      : undefined;

    if (details) {
      await ioRedis.del(`external:${body.state}`);
    }

    const refresh = await ioRedis.get(`refresh:${body.state}`);
    if (refresh) {
      await ioRedis.del(`refresh:${body.state}`);
    }

    // A super admin's preview pass, minted with the auth URL for this very
    // platform (getIntegrationUrl), while the platform is still in preview.
    const previewFor = await ioRedis.get(`preview:${body.state}`);
    if (previewFor) {
      await ioRedis.del(`preview:${body.state}`);
    }
    const preview =
      previewFor === integration &&
      this._integrationManager.isPreview(integration);

    // A platform still "Coming soon" takes no new channels, also
    // with a state minted for another platform or before it was turned off.
    if (
      !refresh &&
      !preview &&
      !this._integrationManager.isOffered(integration)
    ) {
      throw new HttpException(
        `The ${this._integrationManager.label(integration)} channel isn't available yet.`,
        403
      );
    }

    const onboarding = await ioRedis.get(`onboarding:${body.state}`);
    if (onboarding) {
      await ioRedis.del(`onboarding:${body.state}`);
    }

    // The login a reconnect was made through. The channel moves under it.
    let reconnectedBy: string | undefined;

    const {
      error,
      accessToken,
      expiresIn,
      refreshToken,
      id,
      name,
      picture,
      username,
      additionalSettings,
      grantedScopes,
      // eslint-disable-next-line no-async-promise-executor
    } = await new Promise<AuthTokenDetails>(async (res) => {
      try {
        const auth = body.sdkToken
          ? await integrationProvider.authenticateSdkToken!(body.sdkToken)
          : await integrationProvider.authenticate(
              {
                code: body.code,
                codeVerifier: getCodeVerifier,
                refresh: body.refresh,
                organizationId: organization,
              },
              details ? JSON.parse(details) : undefined
            );

        if (typeof auth === 'string') {
          return res({
            error: auth,
            accessToken: '',
            id: '',
            name: '',
            picture: '',
            username: '',
            additionalSettings: [],
          });
        }

        if (refresh && integrationProvider.reConnect) {
          Logger.log('Provider reconnect triggered');
          try {
            const newAuth = await integrationProvider.reConnect(
              auth.id,
              refresh,
              auth.accessToken
            );
            // The page comes from reConnect, the tokens from the sign-in,
            // as in RefreshIntegrationService. `refreshToken: body.refresh`
            // stored the channel id as the refresh token and dropped the
            // expiry, so a reconnected YouTube channel failed its next
            // refresh.
            reconnectedBy = auth.id ? String(auth.id) : undefined;
            return res({ ...auth, ...newAuth });
          } catch (err: any) {
            return res({
              error: err.message,
              accessToken: '',
              id: '',
              name: '',
              picture: '',
              username: '',
              additionalSettings: [],
            });
          }
        }

        return res(auth);
      } catch (err) {
        if (err instanceof NotEnoughScopes) {
          return res({
            error: err.message,
            accessToken: '',
            id: '',
            name: '',
            picture: '',
            username: '',
            additionalSettings: [],
          });
        }

        // The customer sees "Authentication failed"; the reason was lost
        // (upstream 2e2d8ed0). The message only, not the request.
        console.error(
          `[connect] ${integration} authentication failed: ${
            (err as Error)?.message || err
          }`
        );
        return res({
          error: 'Authentication failed',
          accessToken: '',
          id: '',
          name: '',
          picture: '',
          username: '',
          additionalSettings: [],
        });
      }
    });

    if (error) {
      throw new NotEnoughScopes(error);
    }

    if (!id) {
      throw new NotEnoughScopes('Invalid API key');
    }

    if (refresh && String(id) !== String(refresh)) {
      throw new NotEnoughScopes(
        'Please refresh the channel that needs to be refreshed'
      );
    }

    // Matching the provider account id is not enough: anyone knows their own.
    // A reconnect skips the plan and channel-limit gates below, so it has to
    // be a channel this org already has.
    if (
      refresh &&
      !(await this._integrationService.hasChannel(org.id, integration, refresh))
    ) {
      throw new HttpException('The channel to reconnect was not found', 404);
    }

    let validName = name;
    if (!validName) {
      if (username) {
        validName = username.split('.')[0] ?? username;
      } else {
        validName = `Channel_${String(id).slice(0, 8)}`;
      }
    }

    if (
      process.env.STRIPE_PUBLISHABLE_KEY &&
      org.isTrailing &&
      (await this._integrationService.checkPreviousConnections(
        org.id,
        String(id)
      ))
    ) {
      // The app shows its own text for 412; API clients get it too.
      throw new HttpException(
        'This channel was already connected to another Postra account, so it cannot be added during a free trial.',
        412
      );
    }

    // AE2: the channel count + platform allowlist are checked when the OAuth
    // URL is generated (integrations.controller.getIntegrationUrl), but that is
    // a separate request. A user could mint several `state`s while under the
    // cap and then complete them all here, overshooting the plan. Re-check at
    // the actual channel creation. Skip on refresh/reconnect and when the
    // channel already exists (an update adds no new channel).
    // The slot check and the write, one connection at a time per
    // organisation: two callbacks at once both saw the one free slot and both
    // added a channel. Same lock as switching a channel on.
    // The same Instagram account through the other route would be a second
    // channel posting everything twice; the check and the write hold the
    // account, so the Page pick cannot slip in between. A reconnect keeps
    // what it has.
    const accountLock = refresh
      ? null
      : await this._integrationService.lockSameAccount(
          org.id,
          integration,
          String(id)
        );
    let capLock: string | undefined;
    let createUpdate: Awaited<
      ReturnType<IntegrationService['createOrUpdateIntegration']>
    >;
    try {
      if (process.env.STRIPE_PUBLISHABLE_KEY && !refresh) {
        // Up to 8 s for the one before to finish: the platform's code is good
        // once, so a refusal sent the person through the whole sign-in again.
        // Two clients of one agency coming back from their invite links at
        // the same moment met it.
        capLock = await this._integrationService.takeChannelSlotLock(org.id, 40);
        if (!capLock) {
          throw new HttpException(
            'Another channel is being connected. Please try again.',
            409
          );
        }
      }
      if (!refresh) {
        const other =
          await this._integrationService.connectedThroughOtherRoute(
            org.id,
            integration,
            String(id)
          );
        if (other) {
          throw new HttpException(sameAccountMessage(other), 409);
        }
      }

      if (process.env.STRIPE_PUBLISHABLE_KEY && !refresh) {
        const list = await this._integrationService.getIntegrationsList(org.id);
        const alreadyConnected = list.some(
          (i) =>
            i.internalId === String(id) &&
            i.providerIdentifier === integration
        );
        if (!alreadyConnected) {
          const subscription =
            await this._subscriptionService.getSubscriptionByOrganizationId(
              org.id
            );
          const tier = subscription?.subscriptionTier || 'FREE';
          const allowed =
            pricing[tier]?.allowedProviders || pricing.FREE.allowedProviders;
          // A preview platform is in no plan yet; the channel limit still holds.
          if (!preview && !allowed.includes(integration)) {
            throw new HttpException(
              'This platform is not available on your plan',
              402
            );
          }
          const activeChannels = channelsInUse(list);
          const limit = channelLimitFor({
            isTrailing: org.isTrailing,
            subscription: subscription
              ? { totalChannels: subscription.totalChannels }
              : null,
          });
          if (limit && activeChannels >= limit) {
            throw new HttpException(
              'You have reached the maximum number of channels for your plan',
              402
            );
          }
        }
      }

      createUpdate =
        await this._integrationService.createOrUpdateIntegration(
          additionalSettings,
          !!integrationProvider.oneTimeToken,
          org.id,
          validName.trim(),
          picture,
          'social',
          String(id),
          integration,
          accessToken,
          refreshToken,
          expiresIn,
          username,
          refresh ? false : integrationProvider.isBetweenSteps,
          // The reconnect known to the server counts, not only the one the
          // browser repeats: without it a reconnect of a channel still
          // waiting for its page saved it as finished (upstream #2051).
          refresh || body.refresh,
          body.timezone,
          details
            ? AuthService.encryptSecret(details)
            : integrationProvider.customFields
            ? AuthService.encryptSecret(
                Buffer.from(body.code, 'base64').toString()
              )
            : integrationProvider.isChromeExtension
            ? AuthService.encryptSecret(
                Buffer.from(body.code, 'base64').toString()
              )
            : undefined,
          grantedScopes,
          reconnectedBy
        );
    } finally {
      if (capLock) {
        await ioRedis.del(capLock).catch((): undefined => undefined);
      }
      await this._integrationService.unlockSameAccount(accountLock);
    }

    // Without a session, an invitee picks the page of this very channel on
    // the public route — and nothing else (see saveProviderPage).
    if (invited && integrationProvider.isBetweenSteps && !refresh) {
      await ioRedis.set(
        `invited-page:${body.state}`,
        createUpdate.id,
        'EX',
        3600
      );
    }

    this._refreshIntegrationService
      .startRefreshWorkflow(org.id, createUpdate.id, integrationProvider)
      .catch((err) => {
        Logger.error('Refresh workflow failed', err);
      });

    // Fetch pages if this is a two-step provider and not a refresh, or a
    // reconnect of a channel that never finished choosing its page
    let pages: any[] = [];
    // The platform gave an error, not an empty list.
    let pagesFailed = false;
    const needsPage =
      !!integrationProvider.isBetweenSteps &&
      (!refresh || createUpdate.inBetweenSteps);
    if (needsPage) {
      try {
        // Check which method the provider uses (pages or companies)
        const fetchMethod =
          'pages' in integrationProvider
            ? 'pages'
            : 'companies' in integrationProvider
            ? 'companies'
            : null;

        if (fetchMethod) {
          // @ts-ignore - dynamic method call
          pages = await integrationProvider[fetchMethod](accessToken);
        }
      } catch (err) {
        pagesFailed = true;
        Logger.warn('Failed to fetch pages', err);
      }
    }

    // Several pages can be picked: the picker marks the pages that are
    // already live channels (a page id is the channel's internal id) and caps
    // the others at the free slots plus the one this login holds. Only the
    // cap reaches the page, not the plan behind it (a connect link's client
    // sees it too).
    let maxNew: number | undefined;
    if (integrationProvider.multiAdd && pages.length) {
      const live = new Set(
        (await this._integrationService.getIntegrationsList(org.id))
          .filter(
            (channel) =>
              channel.providerIdentifier === integration &&
              !channel.disabled &&
              !channel.inBetweenSteps
          )
          .map((channel) => String(channel.internalId))
      );
      pages = pages.map((page) => ({
        ...page,
        connected: live.has(String(page.id)),
      }));
      const left = await this._permissionsService.channelsLeft(
        org.id,
        org.isTrailing
      );
      maxNew = left === undefined ? undefined : Math.max(1, left + 1);
    }

    const webhookUrl = await ioRedis.get(`webhookUrl:${body.state}`);
    // Same guard as every other server-side request to a user-supplied URL
    // (upstream 1e4c8dd5). Only enterprise.controller sets this key, and those
    // routes are switched off here, but the sink should not rely on that.
    if (webhookUrl && (await isSafePublicHttpsUrl(webhookUrl))) {
      try {
        await fetch(webhookUrl, {
          dispatcher: ssrfSafeDispatcher,
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            params: AuthService.signJWT({
              apiKey: AuthService.apiKeyForDisplay(org.apiKey),
            }),
          }),
        });
      } catch (err) {}

      await ioRedis.del(`webhookUrl:${body.state}`);
    }

    const returnURL = await ioRedis.get(`redirect:${body.state}`);
    if (returnURL) {
      await ioRedis.del(`redirect:${body.state}`);
      // For the consent tab an app-started flow leaves behind (see
      // getConnectHandoff); as long as a connection attempt lives.
      if (returnURL.startsWith(`${APP_SCHEME}://`)) {
        await ioRedis.set(`connected:${body.state}`, '1', 'EX', 600);
      }
    }

    // For the browser extension to send back with fresh cookies. It names
    // its purpose, so no other token passes for it, and the member it was
    // handed to, so it stops working when they leave. An invitee
    // has no membership to check; the organisation ends theirs by removing
    // the channel.
    const extensionToken = integrationProvider.isChromeExtension
      ? AuthService.signJWT({
          purpose: 'extension',
          integrationId: createUpdate.id,
          organizationId: org.id,
          internalId: String(id),
          provider: integration,
          ...(connectedBy
            ? {
                userId: connectedBy.id,
                tokenVersion: connectedBy.tokenVersion,
              }
            : {}),
        })
      : undefined;

    // Never leak stored credentials (signed/encrypted secrets) back to the
    // caller. These columns hold the integration access token, refresh token
    // and encrypted custom instance details and must stay server-side.
    const {
      token: _token,
      refreshToken: _refreshToken,
      customInstanceDetails: _customInstanceDetails,
      ...safeIntegration
    } = createUpdate as any;

    // Connected at the platform, but not a channel yet: the customer still
    // has to pick a page or an account (the funnel's fifth step). Said last,
    // so a failure above is still recorded as one.
    if (needsPage) {
      markFeatureOutcome(req, 'ok', 'PAGE_CHOICE');
    }

    return {
      ...safeIntegration,
      onboarding: onboarding === 'true',
      pages: withoutProviderTokens(pages),
      ...(pagesFailed ? { pagesFailed: true } : {}),
      ...(integrationProvider.multiAdd && pages.length
        ? { multiAdd: true, maxNew }
        : {}),
      ...(returnURL ? { returnURL } : {}),
      ...(extensionToken ? { extensionToken } : {}),
    };
  }

  @Post('/public/provider/:id/connect')
  @Throttle({ default: { ttl: 300_000, limit: 20 } })
  async saveProviderPage(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req?: Request
  ) {
    if (!body.state) {
      throw new BadRequestException('Invalid state');
    }

    // The session-less route finishes only an invitee's own connection. It
    // took any pending channel of the organisation named by a state, so a
    // state outlived its holder's membership and reached other channels.
    // Members pick their page on the authenticated route.
    const invitedChannel = await ioRedis.get(`invited-page:${body.state}`);
    if (!invitedChannel || invitedChannel !== id) {
      throw new HttpException(
        'Sign in to finish connecting this channel',
        403
      );
    }

    const organization = await ioRedis.get(`organization:${body.state}`);
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    const org = await this._organizationService.getOrgById(organization);
    markFeatureActor(req, { organizationId: organization });
    markFeatureFlow(req, body.state);

    const saved = Array.isArray(body.pages)
      ? await this._integrationService.saveProviderPages(
          org.id,
          id,
          body.pages,
          () => this._permissionsService.canAddChannel(org)
        )
      : await this._integrationService.saveProviderPage(org.id, id, body);
    // Nothing saved from several pages: the picker stays open, and the
    // invitee may choose again.
    if ('saved' in saved && saved.saved === 0) {
      return saved;
    }
    await ioRedis.del(`invited-page:${body.state}`);
    return saved;
  }

  @Post('/extension-refresh')
  async extensionRefreshCookies(
    @Body() body: { jwt: string; cookies: string },
    @Req() req?: Request
  ) {
    let payload: any;
    try {
      payload = AuthService.verifyJWT(body.jwt);
    } catch {
      throw new HttpException('Invalid token', 401);
    }

    // Only a token issued for the extension. Any JWT carrying these four
    // fields used to do.
    if (payload?.purpose !== 'extension') {
      throw new HttpException('Invalid token', 401);
    }

    const { integrationId, organizationId, internalId, provider } = payload;
    if (!integrationId || !organizationId || !internalId || !provider) {
      throw new HttpException('Invalid token payload', 400);
    }

    if (
      !this._integrationManager
        .getAllowedSocialsIntegrations()
        .includes(provider)
    ) {
      throw new HttpException('Integration not allowed', 400);
    }

    // The member who connected it must still be one, with the same password
    // generation and an account in good standing - as social-connect checks.
    if (
      payload.userId &&
      !(await this._organizationService.getSessionMembership(
        payload.userId,
        organizationId,
        payload.tokenVersion ?? 0
      ))
    ) {
      throw new HttpException('No longer a member of this organization', 403);
    }

    const integration = await this._integrationService.getIntegrationById(
      organizationId,
      integrationId
    );
    if (!integration || integration.internalId !== internalId) {
      throw new HttpException('Integration not found', 404);
    }

    const integrationProvider =
      this._integrationManager.getSocialIntegration(provider);
    if (!integrationProvider?.isChromeExtension) {
      throw new HttpException('Not a Chrome extension integration', 400);
    }

    let cookiesPayload: any;
    try {
      cookiesPayload = JSON.parse(Buffer.from(body.cookies, 'base64').toString());
    } catch {
      throw new HttpException('Invalid cookies payload', 400);
    }

    const authResult = await integrationProvider.authenticate({
      code: body.cookies,
      codeVerifier: '',
    });

    if (typeof authResult === 'string') {
      throw new HttpException(authResult, 400);
    }

    if (String(authResult.id) !== String(integration.internalId)) {
      await this._integrationService.refreshNeeded(
        organizationId,
        integrationId
      );
      // 200 for the extension, but the channel was not refreshed.
      markFeatureOutcome(req, 'rejected', 'ACCOUNT_MISMATCH');
      return { success: false, reason: 'account_mismatch' };
    }

    await this._integrationService.createOrUpdateIntegration(
      undefined,
      false,
      organizationId,
      integration.name,
      undefined,
      'social',
      integration.internalId,
      integration.providerIdentifier,
      authResult.accessToken,
      '',
      authResult.expiresIn,
      undefined,
      false,
      undefined,
      undefined,
      AuthService.signJWT(cookiesPayload)
    );

    return { success: true };
  }
}
