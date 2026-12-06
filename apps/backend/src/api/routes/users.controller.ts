import { Throttle } from '@nestjs/throttler';
import {
  RegisterPushTokenDto,
  RemovePushTokenDto,
} from '@gitroom/nestjs-libraries/dtos/users/push-token.dto';
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { Organization, User } from '@prisma/client';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { Response, Request } from 'express';
import { AuthService } from '@gitroom/backend/services/auth/auth.service';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import {
  clearSessionCookies,
  expireDomainWideCookies,
  sessionCookieOptions,
} from '@gitroom/nestjs-libraries/services/auth/remove.auth';
import { channelLimitFor } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { ApiTags } from '@nestjs/swagger';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { UserDetailDto } from '@gitroom/nestjs-libraries/dtos/users/user.details.dto';
import { EmailNotificationsDto } from '@gitroom/nestjs-libraries/dtos/users/email-notifications.dto';
import { problemReportHtml } from '@gitroom/backend/api/routes/problem.report';
import { decodeScreenshot, screenshotLink, storeScreenshot } from '@gitroom/backend/api/routes/problem.report.screenshot';
import { aiUnlocksAt } from '@gitroom/nestjs-libraries/services/ai.cooldown';
import { aiHourApplies } from '@gitroom/backend/services/auth/account-age.guard';
import { ProblemReportDto } from '@gitroom/nestjs-libraries/dtos/users/problem.report.dto';
import { TimezoneDto } from '@gitroom/nestjs-libraries/dtos/users/timezone.dto';
import { HttpForbiddenException } from '@gitroom/nestjs-libraries/services/exception.filter';
import { RealIP } from 'nestjs-real-ip';
import { UserAgent } from '@gitroom/nestjs-libraries/user/user.agent';
import { TrackEnum } from '@gitroom/nestjs-libraries/user/track.enum';
import { TrackService } from '@gitroom/nestjs-libraries/track/track.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { AuthorizationActions, Sections } from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';
import { MobilePushService } from '@gitroom/nestjs-libraries/database/prisma/mobile-push/mobile.push.service';
import { AuditService } from '@gitroom/nestjs-libraries/database/prisma/audit/audit.service';
import {
  clearImpersonateCookie,
  setImpersonateCookie,
} from '@gitroom/backend/services/auth/impersonate.cookie';
import { bustAuthContextCache } from '@gitroom/backend/services/auth/auth.middleware';
import { StripeService } from '@gitroom/nestjs-libraries/services/stripe.service';
import { AccountDeletionService } from '@gitroom/backend/services/auth/account.deletion.service';
import { pickEmailLang } from '@gitroom/backend/services/auth/auth.emails';
import {
  OAUTH_CONNECT_COOKIE,
  oauthStateCookieOptions,
} from '@gitroom/backend/services/auth/oauth.state.cookie';
import { CONNECTABLE_PROVIDERS } from '@gitroom/backend/services/auth/sign-in-address';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { isPreviewOrganization } from '@gitroom/nestjs-libraries/integrations/integration.manager';

@ApiTags('User')
@Controller('/user')
export class UsersController {
  constructor(
    private _subscriptionService: SubscriptionService,
    private _authService: AuthService,
    private _orgService: OrganizationService,
    private _userService: UsersService,
    private _trackService: TrackService,
    private _mobilePush: MobilePushService,
    private _auditService: AuditService,
    private _stripeService: StripeService,
    private _notificationService: NotificationService,
    private _accountDeletion: AccountDeletionService
  ) {}

  // Register/refresh an Expo push token for the Postra Mobile app.
  @Post('/push-token')
  async registerPushToken(
    @GetUserFromRequest() user: User,
    @GetOrgFromRequest() organization: Organization,
    @Body() body: RegisterPushTokenDto
  ) {
    await this._mobilePush.registerToken(
      user.id,
      organization.id,
      body.token,
      body.platform || 'unknown',
      body.deviceSecret
    );
    return { success: true };
  }

  @Delete('/push-token')
  async removePushToken(
    @GetUserFromRequest() user: User,
    @Body() body: RemovePushTokenDto
  ) {
    await this._mobilePush.removeToken(body.token, user.id);
    return { success: true };
  }
  @Get('/self')
  async getSelf(
    @GetUserFromRequest() user: User,
    @GetOrgFromRequest() organization: Organization,
    @Req() req: Request
  ) {
    if (!organization) {
      throw new HttpForbiddenException();
    }

    // Resolved state, not the presence of a cookie: an id that matches nothing
    // used to light up the banner while the session was still the admin's own.
    const impersonate = !!(req as any).impersonatedBy;
    // @ts-ignore
    return {
      ...user,
      orgId: organization.id,
      // @ts-ignore
      totalChannels: !process.env.STRIPE_PUBLISHABLE_KEY ? 10000 : channelLimitFor(organization),
      // @ts-ignore
      tier: organization?.subscription?.subscriptionTier || (!process.env.STRIPE_PUBLISHABLE_KEY ? 'ULTIMATE' : 'FREE'),
      // @ts-ignore
      role: organization?.users[0]?.role,
      // @ts-ignore
      isLifetime: !!organization?.subscription?.isLifetime,
      // The plan is billed by Apple (bought in the iOS app): it is changed
      // and cancelled in the customer's Apple ID settings, not here.
      // @ts-ignore
      appleBilled: !!organization?.subscription?.appleOriginalTransactionId,
      admin: !!user.isSuperAdmin,
      // Preview platforms in the channel picker: a super admin's, or a
      // preview organisation's (a platform reviewer's login).
      previewChannels:
        !!user.isSuperAdmin || isPreviewOrganization(organization.id),
      impersonate,
      isTrailing: !process.env.STRIPE_PUBLISHABLE_KEY ? false : organization?.isTrailing,
      // The billing pages promise a trial from this; an email that already
      // had one gets none at checkout, so it is not promised either.
      allowTrial:
        organization?.allowTrial &&
        // @ts-ignore the request's organisation is loaded with its subscription
        !organization?.subscription &&
        !!process.env.STRIPE_PUBLISHABLE_KEY
          ? await this._stripeService.trialOffered(
              organization.id,
              organization.paymentId,
              user.email,
              true
            )
          : organization?.allowTrial,
      streakSince: organization?.streakSince || null,
      // The end of the AI hour after signup (AccountAgeGuard), so the AI
      // buttons can show it before a click instead of refusing after one.
      aiUnlocksAt: aiUnlocksAt(user.createdAt, aiHourApplies(organization)),
      // @ts-ignore
      publicApi: organization?.users[0]?.role === 'SUPERADMIN' || organization?.users[0]?.role === 'ADMIN' ? AuthChecker.apiKeyForDisplay(organization?.apiKey) : '',
    };
  }

  @Get('/personal')
  async getPersonalInformation(@GetUserFromRequest() user: User) {
    return this._userService.getPersonal(user.id);
  }

  @Get('/impersonate')
  async getImpersonate(
    @GetUserFromRequest() user: User,
    @Query('name') name: string
  ) {
    if (!user.isSuperAdmin) {
      throw new ForbiddenException('Only Postra administrators can do this');
    }

    return this._userService.getImpersonateUser(name);
  }

  @Post('/impersonate')
  async setImpersonate(
    @GetUserFromRequest() user: User,
    @Body('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @Req() req: Request
  ) {
    // A session that is already impersonating carries the target's
    // permissions, not the admin's — but it still has to be able to stop, and
    // the admin behind it passed the same gate to get here.
    const impersonatedBy = (req as any).impersonatedBy as string | undefined;
    if (!user.isSuperAdmin && !impersonatedBy) {
      throw new ForbiddenException('Only Postra administrators can do this');
    }

    // An empty id is "stop", not "impersonate nobody". It used to travel the
    // same path as a start: an empty cookie written for another year, and an
    // `admin.impersonate` row indistinguishable from the row that began it.
    if (!id) {
      clearImpersonateCookie(response);
      // Who stopped, so a stop pairs with its start. While
      // impersonating, `user` is the target; record() puts the admin from
      // the JWT in its place and the target beside it.
      this._auditService.record({
        action: 'admin.impersonate.stop',
        userId: user.id,
      });

      if (process.env.NOT_SECURED) {
        response.header('impersonate', '');
      }
      return { stopped: true };
    }

    // Validate before writing anything. Any id at all used to set a year-long
    // cookie; when it resolved to nothing the middleware quietly carried on as
    // the admin, while /user/self read the cookie's mere presence and showed a
    // banner saying they were impersonating themselves — for up to a year.
    const target = await this._orgService.getUserOrg(id);
    if (!target) {
      throw new HttpException('No such user organization', 404);
    }

    this._auditService.record({
      action: 'admin.impersonate',
      userId: user.id,
      organizationId: target.organization.id,
      metadata: {
        impersonatedUserOrg: id,
        impersonatedUserId: target.user.id,
      },
    });

    setImpersonateCookie(response, id);

    if (process.env.NOT_SECURED) {
      response.header('impersonate', id);
    }

    return { impersonating: target.user.email };
  }

  @Post('/personal')
  async changePersonal(
    @GetOrgFromRequest() organization: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: UserDetailDto
  ) {
    return this._userService.changePersonal(user.id, organization.id, body);
  }

  // "Report a problem" also lands in the team's inbox. Sentry keeps the report
  // and its screenshot, but sends no mail on our plan: a report sent on
  // 2026-10-03 sat in Sentry unseen. Reply-To is the reporter, so answering
  // is one click.
  @Post('/problem-report')
  @Throttle({ default: { ttl: 3600000, limit: 10 } })
  async problemReport(
    @GetOrgFromRequest() organization: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: ProblemReportDto
  ) {
    const replyTo = body.email || user.email;
    const shot = decodeScreenshot(body.screenshot);
    const screenshotFile = shot
      ? await storeScreenshot(shot).catch((err): undefined => {
          Logger.error(`problem-report screenshot not stored: ${err?.message}`);
          return undefined;
        })
      : undefined;
    const screenshotUrl = screenshotFile && screenshotLink(screenshotFile);
    if (body.screenshot && !shot) {
      Logger.warn(`problem-report screenshot refused (${body.screenshot.slice(0, 30)}…, ${body.screenshot.length} chars)`);
    }
    await this._notificationService.sendEmail(
      process.env.EMAIL_ADMIN_ADDRESS || process.env.EMAIL_FROM_ADDRESS!,
      // The mail template puts the subject into HTML unescaped.
      `Problem report from ${organization.name.replace(/[<>&"']/g, '')}`.slice(0, 150),
      problemReportHtml({
        message: body.message,
        name: body.name,
        email: replyTo,
        organization: organization.name,
        page: body.page,
        eventId: body.eventId,
        screenshotUrl,
        screenshotLost: !!body.screenshot && !screenshotUrl,
      }),
      replyTo
    );
    // Lets the widget test tell a kept screenshot from a dropped one.
    return {
      ok: true,
      screenshot: screenshotUrl ? 'stored' : body.screenshot ? 'lost' : 'none',
    };
  }

  // Settings → Sign-in methods: the password (set or not) and every Google
  // or Apple way in, with which of them can be connected from here.
  @Get('/sign-in-methods')
  async signInMethods(@GetUserFromRequest() user: User) {
    const account = await this._userService.getUserById(user.id);
    const identities = await this._userService.listIdentities(user.id);
    // A password counts only where it opens this account: with an account
    // made with a password at the same address, it opens that one instead.
    const password =
      !!account?.password &&
      (account.providerName === 'LOCAL' ||
        !(await this._userService.passwordAccountElsewhere(account.id, account.email)));
    return {
      email: account?.email || user.email,
      password,
      identities: identities.map((i) => ({
        id: i.id,
        provider: i.provider,
        email: i.email || '',
        createdAt: i.createdAt,
      })),
      connectable: CONNECTABLE_PROVIDERS,
    };
  }

  // The provider's sign-in page, for connecting it to this account. The
  // browser comes back to Settings (the callback page knows the state).
  @Get('/sign-in-methods/:provider/link')
  @Throttle({ default: { ttl: 900_000, limit: 10 } })
  async signInMethodLink(
    @GetUserFromRequest() user: User,
    @Param('provider') provider: string,
    @Res({ passthrough: true }) response: Response
  ) {
    try {
      const { link, nonce } = await this._authService.connectLink(
        String(provider || '').toUpperCase(),
        user.id
      );
      response.cookie(OAUTH_CONNECT_COOKIE, nonce, oauthStateCookieOptions());
      return { link };
    } catch {
      throw new HttpException('This sign-in method cannot be connected here.', 400);
    }
  }

  // A link to set a password, mailed to the account's address.
  @Post('/sign-in-methods/password')
  @Throttle({ default: { ttl: 900_000, limit: 3 } })
  async signInMethodPassword(
    @GetUserFromRequest() user: User,
    @Req() req: Request
  ) {
    const result = await this._authService.sendSetPasswordMail(
      user.id,
      pickEmailLang(req)
    );
    if (result === 'has_password') {
      throw new HttpException('Your account already has a password.', 409);
    }
    if (result === 'address_taken') {
      throw new HttpException(
        'Another Postra account signs in with this email and a password, so a password cannot be added here.',
        409
      );
    }
    if (result !== 'sent') {
      throw new HttpException(
        'We could not send the email. Please try again later.',
        502
      );
    }
    return { sent: true };
  }

  // Declared after /password, which this pattern would otherwise take.
  @Post('/sign-in-methods/:provider')
  @Throttle({ default: { ttl: 900_000, limit: 10 } })
  async signInMethodConnect(
    @GetUserFromRequest() user: User,
    @Param('provider') provider: string,
    @Body('code') code: string,
    @Body('state') state: string,
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response
  ) {
    const { maxAge: _maxAge, ...cookieScope } = oauthStateCookieOptions();
    response.clearCookie(OAUTH_CONNECT_COOKIE, cookieScope);
    let result: 'connected' | 'already' | 'taken';
    try {
      result = await this._authService.connectFinish(
        String(provider || '').toUpperCase(),
        typeof code === 'string' ? code : '',
        typeof state === 'string' ? state : '',
        req.cookies?.[OAUTH_CONNECT_COOKIE],
        user,
        pickEmailLang(req)
      );
    } catch (e: any) {
      throw new HttpException(
        e?.message === 'Invalid or expired state'
          ? 'This link has expired. Please try connecting again.'
          : 'Connecting failed. Please try again.',
        400
      );
    }
    if (result === 'taken') {
      throw new HttpException(
        'This account already signs in to another Postra account.',
        409
      );
    }
    return { connected: true };
  }

  @Delete('/sign-in-methods/:id')
  async signInMethodRemove(
    @GetUserFromRequest() user: User,
    @Param('id') id: string
  ) {
    const result = await this._userService.unlinkIdentity(user.id, String(id));
    if (result === 'not_found') {
      throw new HttpException('Sign-in method not found.', 404);
    }
    if (result === 'last') {
      throw new HttpException(
        'This is the only way to sign in to your account. Set a password or connect another account first.',
        409
      );
    }
    await bustAuthContextCache(user.id);
    return { removed: true };
  }

  @Get('/email-notifications')
  async getEmailNotifications(@GetUserFromRequest() user: User) {
    return this._userService.getEmailNotifications(user.id);
  }

  @Post('/email-notifications')
  async updateEmailNotifications(
    @GetUserFromRequest() user: User,
    @Body() body: EmailNotificationsDto
  ) {
    return this._userService.updateEmailNotifications(user.id, body);
  }

  @Post('/timezone')
  async updateTimezone(
    @GetUserFromRequest() user: User,
    @Body() body: TimezoneDto
  ) {
    await this._userService.updateTimezone(user.id, body);
    // /user/self reads the user through the auth cache; without this the
    // page reloaded after saving still drew the calendar in the old timezone.
    await bustAuthContextCache(user.id);
    return { timezoneName: body.timezoneName || null };
  }

  @Post('/api-key/rotate')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async rotateApiKey(
    @GetOrgFromRequest() organization: Organization,
    @GetUserFromRequest() user: User
  ) {
    await this._orgService.updateApiKey(organization.id);
    this._auditService.record({
      action: 'security.apikey.rotate',
      userId: user.id,
      organizationId: organization.id,
    });
    // The old key lives in the 30s auth-context cache — drop it so the
    // rotation takes effect immediately.
    await bustAuthContextCache(user.id);
    // The page reads the new key from /user/self; the whole organisation row
    // came back here, its stored key hash and Stripe customer id with it.
    return { success: true };
  }

  @Get('/subscription')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async getSubscription(@GetOrgFromRequest() organization: Organization) {
    const subscription =
      await this._subscriptionService.getSubscriptionByOrganizationId(
        organization.id
      );

    return subscription ? { subscription } : { subscription: undefined };
  }

  // What an invitation is for, without accepting it: the join page asks
  // "Join X as Y?" before anything is written.
  @Get('/invite-preview')
  async invitePreview(
    @GetUserFromRequest() user: User,
    @Query('org') org: string
  ) {
    const invite = this._authService.getOrgFromCookie(org);
    if (!invite) {
      return { valid: false };
    }
    if (this._authService.invitationIsForAnotherAddress(invite, user.email)) {
      return { valid: false, reason: 'other_email' };
    }
    const organization = await this._orgService.getOrgById(invite.orgId);
    if (!organization) {
      return { valid: false };
    }
    return {
      valid: true,
      organization: organization.name,
      role: invite.role,
      email: user.email,
    };
  }

  @Post('/join-org')
  async joinOrg(
    @GetUserFromRequest() user: User,
    @Body('org') org: string,
    @Res({ passthrough: true }) response: Response
  ) {
    const getOrgFromCookie = this._authService.getOrgFromCookie(org);

    if (!getOrgFromCookie) {
      return response.status(200).json({ id: null });
    }
    if (
      this._authService.invitationIsForAnotherAddress(getOrgFromCookie, user.email)
    ) {
      return response.status(200).json({ id: null, reason: 'other_email' });
    }

    const addedOrg = await this._orgService.addUserToOrg(
      user.id,
      getOrgFromCookie.id,
      getOrgFromCookie.orgId,
      getOrgFromCookie.role
    );

    // The user's organisations sit in the 30s auth-context cache: without
    // this, the app switched to the new organisation and landed back in the
    // old one until the cache ran out.
    await bustAuthContextCache(user.id);

    // A full team is said so; the page read a bare {id: null} as
    // "expired or already used". 200, not 402: the person joining does not
    // pay for that workspace, and 402 opens the paywall.
    if (addedOrg === 'no_seats') {
      response.status(200).json({ id: null, reason: 'no_seats' });
      return;
    }
    response.status(200).json({
      id: typeof addedOrg !== 'boolean' ? addedOrg.organizationId : null,
    });
  }

  // The list every member's browser loads for the organisation switcher. It
  // carried the API key (a SUPERADMIN credential for the public API and MCP)
  // and the Stripe customer id to every member, USER included;
  // /user/self shows the key to admins only, and nothing here needs either.
  // Only the fields the switchers read (web and mobile), so a column added to
  // Organization later does not reach every member by default (upstream
  // 8ad0df3d).
  @Get('/organizations')
  async getOrgs(@GetUserFromRequest() user: User) {
    return (await this._orgService.getOrgsByUserId(user.id))
      .filter((f) => !f.users[0].disabled)
      .map(({ id, name, users, subscription }) => ({
        id,
        name,
        users,
        subscription,
      }));
  }

  @Post('/change-org')
  changeOrg(
    @Body('id') id: string,
    @Res({ passthrough: true }) response: Response
  ) {
    // An older domain-wide `showorg` (from before cookies became host-only)
    // is sent first and
    // would win over this one: the switch would not take.
    expireDomainWideCookies(response, ['showorg']);
    response.cookie('showorg', id, {
      ...sessionCookieOptions(),
      expires: new Date(Date.now() + 1000 * 60 * 60 * 24 * 365),
    });

    if (process.env.NOT_SECURED) {
      response.header('showorg', id);
    }

    response.status(200).send();
  }

  /**
   * Hand the app a fresh token for the session it already holds. Called on
   * launch, so a phone in regular use never reaches the token's expiry; one
   * left alone for longer than that asks for the password again. The session id
   * is carried over, so signing out still ends every token handed out here.
   */
  @Post('/refresh-token')
  refreshToken(@Req() request: Request) {
    const current = (request.headers.auth as string) || request.cookies?.auth;
    return { token: this._authService.refreshMobileJwt(current) };
  }

  @Post('/logout')
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response
  ) {
    // Clearing the cookie used to be all that happened: a token in the app's
    // Keychain, or a browser cookie someone had copied, kept working for the
    // rest of its life. Both carry a session id now, and this is
    // where it stops being accepted.
    await this._authService.endMobileSession(
      (request.headers.auth as string) || request.cookies?.auth
    );

    response.header('logout', 'true');
    // The host-only cookies and the domain-wide ones from before them.
    // `impersonate` too: a super admin who signs out mid-impersonation is
    // otherwise impersonating again on the next sign-in.
    clearSessionCookies(response);

    response.status(200).send();
  }

  // GDPR / RODO right to erasure + Meta data-deletion. A session alone does
  // not delete: with the account's password it goes now (200 {deleted}),
  // without one we email a confirmation link (202 {confirm: 'email'}) and
  // /auth/delete-account finishes it. The apps already in the stores send no
  // body and treat any 2xx as done, so they get the email and sign out.
  @Post('/delete')
  @Throttle({ default: { ttl: 3_600_000, limit: 5 } })
  async deleteSelf(
    @GetUserFromRequest() user: User,
    @Req() req: Request,
    @Body('password') password: unknown,
    @Res({ passthrough: true }) response: Response
  ) {
    const result = await this._accountDeletion.request(
      user.id,
      password,
      pickEmailLang(req)
    );
    if ('confirm' in result) {
      response.status(202);
      return result;
    }

    response.header('logout', 'true');
    clearSessionCookies(response);

    response.status(200);
    return result;
  }

  @Post('/t')
  @Throttle({ default: { ttl: 300_000, limit: 120 } })
  async trackEvent(
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request,
    @GetUserFromRequest() user: User,
    @RealIP() ip: string,
    @UserAgent() userAgent: string,
    @Body()
    body: { tt: TrackEnum; fbclid: string; additional: Record<string, any> }
  ) {
    const uniqueId = req?.cookies?.track || makeId(10);
    const fbclid = req?.cookies?.fbclid || body.fbclid;
    await this._trackService.track(
      uniqueId,
      ip,
      userAgent,
      body.tt,
      body.additional,
      fbclid,
      user
    );
    if (!req.cookies.track) {
      res.cookie('track', uniqueId, {
        ...(!process.env.NOT_SECURED
          ? {
              secure: true,
              httpOnly: true,
              sameSite: 'lax',
            }
          : {}),
        expires: new Date(Date.now() + 1000 * 60 * 60 * 24 * 365),
      });
    }

    res.status(200).json({
      track: uniqueId,
    });
  }
}
