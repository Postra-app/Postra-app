import {
  isUndeliverable,
  UndeliverableAddressError,
} from '@gitroom/nestjs-libraries/emails/undeliverable.address';
import { Injectable, Logger } from '@nestjs/common';
import { Provider, User } from '@prisma/client';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { LoginUserDto } from '@gitroom/nestjs-libraries/dtos/auth/login.user.dto';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { AuthProviderManager } from '@gitroom/backend/services/auth/providers/providers.manager';
import {
  appleSignInEnabled,
  exchangeAppleCode,
  verifyAppleIdentityToken,
} from '@gitroom/backend/services/auth/providers/apple.provider';
import { encryptSecret } from '@gitroom/helpers/auth/secrets-at-rest';
import dayjs from 'dayjs';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { ForgotReturnPasswordDto } from '@gitroom/nestjs-libraries/dtos/auth/forgot-return.password.dto';
import { EmailService } from '@gitroom/nestjs-libraries/services/email.service';
import { normalizeEmail } from '@gitroom/helpers/utils/email.normalize';
import {
  cleanSignupSource,
  signupSourceFromParams,
} from '@gitroom/helpers/utils/signup.source';
import disposableDomains from 'disposable-email-domains';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { bustAuthContextCache } from '@gitroom/nestjs-libraries/redis/auth-context.cache';
import {
  authEmailFooter,
  authEmails,
  accountLang,
  EmailLang,
} from '@gitroom/backend/services/auth/auth.emails';
import {
  CONNECT_STATE_PREFIX,
  CONNECTABLE_PROVIDERS,
  ProviderIdentity,
  providerLabel,
  providerOwnsAddress,
} from '@gitroom/backend/services/auth/sign-in-address';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import {
  MOBILE_TOKEN_EXPIRES_IN,
  MOBILE_TOKEN_TTL_SECONDS,
  SESSION_MAX_AGE_SECONDS,
  revokeMobileSession,
} from '@gitroom/nestjs-libraries/redis/mobile-session';
import { HttpForbiddenException } from '@gitroom/nestjs-libraries/services/exception.filter';

// Per-account login lockout (brute-force defense, independent of IP throttling).
// What a password is compared with when no account has the address, so a
// sign-in costs the same either way. Hashed once, from a value nobody knows.
let standInHash: string | undefined;
const unknownUserHash = () =>
  (standInHash ??= AuthChecker.hashPassword(randomUUID()));

const MAX_LOGIN_FAILURES = 10;
const LOGIN_LOCKOUT_WINDOW_SECONDS = 15 * 60;

// Sign-in mails (activation, password reset) are sent directly, never
// through the Temporal mail queue. With the queue down, registration answered
// 400 for an account it had created and no mail came; with the
// queue's workflow stuck, signals are still accepted, so no fallback ever
// fired and the mail never left; and the reset mail had no fallback at all —
// it vanished without a log (upstream 1f5f24e5). They are few and urgent.
export const sendActivationMail = async (
  emails: Pick<EmailService, 'sendEmailSync'>,
  to: string,
  subject: string,
  html: string,
  footer?: string
) => {
  await emails.sendEmailSync(to, subject, html, undefined, footer);
};

/** What "forgot password" did, for the form to say it. */
export type ForgotResult =
  | { forgot: true }
  | { forgot: false; reason: 'no_account' | 'send_failed' | 'undeliverable' }
  | { forgot: false; reason: 'provider'; provider: string };

export const ACTIVATION_WRONG_PASSWORD =
  'That is not the password you signed up with. Try again, or choose a new password below.';
export const LOGIN_LOCKED_OUT =
  'Too many failed login attempts. Please try again in a few minutes.';
export const ACTIVATION_LINK_INVALID =
  'This activation link is invalid or has expired.';

const ACCOUNT_SUSPENDED =
  'This account is suspended. Contact hello@postra.co.uk if you think this is a mistake.';

// How long the browser a sign-up was made in is remembered as such.
export const REGISTRATION_PROOF_TTL_SECONDS = 7 * 24 * 60 * 60;

// What routeAuth is given from the invitation cookie: the invitation read by
// getOrgFromCookie, or nothing.
type TeamInvite =
  | boolean
  | {
      orgId: string;
      role: 'USER' | 'ADMIN';
      id: string;
      email?: string;
      sendEmail?: boolean;
    };

// An invitation counts for the address it was written to and no other: a
// link copied without an address, or passed on to someone else, opens
// nothing while sign-ups are closed. Matched like a promised plan: exactly,
// or as the same mailbox (Gmail dots) when neither side carries a +tag.
const invitedAddress = (
  invite: TeamInvite | { email?: string } | undefined,
  email?: string | null
) => {
  if (!invite || typeof invite === 'boolean' || !invite.email || !email) {
    return false;
  }
  const invited = invite.email.trim().toLowerCase();
  const address = email.trim().toLowerCase();
  if (invited === address) return true;
  const tagged = (a: string) => a.split('@')[0].includes('+');
  return (
    !tagged(invited) &&
    !tagged(address) &&
    normalizeEmail(invited) === normalizeEmail(address)
  );
};

// What oauthLink stored for a state, cleaned again on the way out; undefined
// when there is nothing.
const readSignupSource = (stored: string | null) => {
  try {
    const source = cleanSignupSource(stored ? JSON.parse(stored) : null);
    return Object.keys(source).length ? source : undefined;
  } catch {
    return undefined;
  }
};

// What the app sends to make an account: the workspace name and the
// person's ticked consent (the controller refuses the request without it),
// plus what the web sign-up records about where it came from.
export type NativeSignUp = {
  company: string;
  platform: 'ios' | 'android';
  ip: string;
  userAgent: string;
  language?: EmailLang;
};

export type NativeSignInResult =
  | { jwt: string; user: User; created: boolean; organizationId?: string }
  | {
      error:
        | 'invalid'
        | 'no_account'
        | 'password_account'
        | 'other_account'
        | 'closed';
      provider?: Provider;
    };

@Injectable()
export class AuthService {
  private readonly _logger = new Logger(AuthService.name);

  constructor(
    private _userService: UsersService,
    private _organizationService: OrganizationService,
    private _notificationService: NotificationService,
    private _emailService: EmailService,
    private _providerManager: AuthProviderManager,
    // A comp promised to the address before it signed up (influencers).
    private _subscriptionService?: SubscriptionService
  ) {}
  // While sign-ups are closed, an address an admin promised a plan to
  // (influencers before launch) can still sign up, by password or with a
  // provider that verified the address; nobody else can. An invitation to a
  // team lets its own address in the same way: the owner of a workspace
  // could invite a colleague, who was then told sign-ups are closed.
  private async registrationGate(
    provider: string,
    email?: string | null,
    invite?: TeamInvite
  ): Promise<'open' | 'promised' | 'team' | 'closed'> {
    if (
      process.env.DISABLE_REGISTRATION !== 'true' ||
      provider === Provider.GENERIC ||
      (await this._organizationService.getCount()) === 0
    ) {
      return 'open';
    }
    if (email && (await this._subscriptionService?.hasPendingGrant(email))) {
      return 'promised';
    }
    if (invitedAddress(invite, email)) {
      return 'team';
    }
    return 'closed';
  }

  async describeOffer(code: string) {
    return (await this._subscriptionService?.describeSignupOffer(code)) ?? null;
  }

  async canRegister(
    provider: string,
    email?: string | null,
    invite?: TeamInvite
  ) {
    return (await this.registrationGate(provider, email, invite)) !== 'closed';
  }

  // Makes the account (and claims the promise) only if the gate lets it in.
  // Let in by a promise: one sign-up per address at a time, and the promise
  // checked again under the lock, so a password and a Google sign-up racing
  // for the same address cannot both get in while sign-ups are closed.
  private async admit<T>(
    provider: string,
    email: string | null | undefined,
    create: () => Promise<T>,
    invite?: TeamInvite
  ): Promise<T> {
    const gate = await this.registrationGate(provider, email, invite);
    if (gate === 'closed') {
      throw new Error('Registration is disabled');
    }
    if (gate === 'open' || gate === 'team') {
      return create();
    }
    const lock = `register-invite:${normalizeEmail(email!)}`;
    if ((await ioRedis.set(lock, '1', 'EX', 120, 'NX')) !== 'OK') {
      throw new Error('Registration is disabled');
    }
    try {
      if (!(await this._subscriptionService?.hasPendingGrant(email))) {
        throw new Error('Registration is disabled');
      }
      return await create();
    } finally {
      await ioRedis.del(lock);
    }
  }

  async routeAuth(
    provider: Provider,
    body: CreateOrgUserDto | LoginUserDto,
    ip: string,
    userAgent: string,
    addToOrg?: TeamInvite,
    lang: EmailLang = 'en'
  ) {
    if (provider === Provider.LOCAL) {
      if (body instanceof CreateOrgUserDto) {
        body.email = body.email.toLowerCase();

        const domain = body.email.split('@')[1];
        if (domain && disposableDomains.includes(domain)) {
          throw new Error('Temporary email addresses are not allowed');
        }

        const normalized = normalizeEmail(body.email);
        const existingNormalized =
          await this._userService.getUserByNormalizedEmail(normalized);
        if (existingNormalized) {
          throw new Error('Email already exists');
        }
      }
      // Signing in, an account made with Google or Apple whose owner set a
      // password counts too; signing up, only one made with a password does,
      // as before.
      const user =
        body instanceof CreateOrgUserDto
          ? await this._userService.getUserByEmail(body.email)
          : await this._userService.getUserWithPasswordAtAddress(body.email);
      if (body instanceof CreateOrgUserDto) {
        if (user) {
          throw new Error('Email already exists');
        }

        // A plan promised to this address waits for the activation link (or
        // a reset link): typing an address proves nothing, and the first
        // stranger to type it took the plan and blocked the owner.
        const create = await this.admit(provider, body.email, async () => {
          const made = await this._organizationService.createOrgAndUser(
            body,
            ip,
            userAgent,
            lang
          );
          // Without an email provider accounts are active from the start and
          // nothing will ever prove the address: the promise goes now, as it
          // always did on such an instance.
          if (made.users[0].user.activated) {
            await this._subscriptionService?.applyPendingGrant(made.id, body.email);
            await this._subscriptionService?.applySignupOffer(made.id);
          }
          return made;
        }, addToOrg);

        const joining = this.invitationToJoin(addToOrg, body.email);
        const addedOrg = joining
          ? await this._organizationService.addUserToOrg(
              create.users[0].user.id,
              joining.id,
              joining.orgId,
              joining.role
            )
          : false;

        const obj = {
          addedOrg,
          jwt: await this.jwt(create.users[0].user),
          userId: create.users[0].user.id,
          organizationId: create.id,
          registrationProof: create.users[0].user.activated
            ? undefined
            : await this.rememberWhoRegistered(create.users[0].user.id),
          language: create.users[0].user.language,
        };
        const activation = authEmails.activation[lang];
        await sendActivationMail(
          this._emailService,
          body.email,
          activation.subject,
          activation.html(
            `${process.env.FRONTEND_URL}/auth/activate/${this.activationToken(
              create.users[0].user
            )}`
          ),
          authEmailFooter[lang]
        );
        return obj;
      }

      const failuresKey = `login_failures:${body.email.toLowerCase()}`;
      const failures = Number((await ioRedis.get(failuresKey)) || 0);
      if (failures >= MAX_LOGIN_FAILURES) {
        throw new Error(
          LOGIN_LOCKED_OUT
        );
      }

      // bcrypt runs for an unknown address too, against a stand-in hash: the
      // time it takes told whether an account existed (~55 ms against
      // ~6 ms). Asynchronous, so a sign-in does not stall the event loop.
      const passwordMatches = await AuthChecker.comparePassword(
        body.password,
        user?.password || unknownUserHash()
      );
      if (!user || !passwordMatches) {
        const total = await ioRedis.incr(failuresKey);
        // The first failure starts the window. A count found with no expiry
        // gets one too: its first increment reached Redis but the answer did
        // not come back, so nothing set it, and a count that never expires
        // locks the address out for good once it reaches the limit.
        if (total === 1 || (await ioRedis.ttl(failuresKey)) < 0) {
          await ioRedis.expire(failuresKey, LOGIN_LOCKOUT_WINDOW_SECONDS);
        }
        throw new Error('Invalid user name or password');
      }

      if (!user.activated) {
        throw new Error('User is not activated');
      }

      await ioRedis.del(failuresKey);
      return {
        addedOrg: false,
        jwt: await this.jwt(user),
        userId: user.id,
        language: user.language,
      };
    }

    const { user, organizationId } = await this.loginOrRegisterProvider(
      provider,
      body as CreateOrgUserDto,
      ip,
      userAgent,
      addToOrg,
      lang
    );

    const joining = this.invitationToJoin(addToOrg, user.email);
    const addedOrg = joining
      ? await this._organizationService.addUserToOrg(
          user.id,
          joining.id,
          joining.orgId,
          joining.role
        )
      : false;
    return {
      addedOrg,
      jwt: await this.jwt(user),
      userId: user.id,
      organizationId,
      language: user.language,
    };
  }

  public getOrgFromCookie(cookie?: string) {
    if (!cookie) {
      return false;
    }

    try {
      const getOrg: any = AuthChecker.verifyJWT(cookie);
      // An invitation and nothing else, and never without its hour: a token
      // with no `timeLimit` passed as one that never runs out, and any token
      // Postra signs could be read as an invitation.
      if (
        getOrg?.purpose !== 'invite' ||
        !getOrg.timeLimit ||
        !dayjs(getOrg.timeLimit).isAfter(dayjs())
      ) {
        return false;
      }

      return getOrg as {
        email: string;
        role: 'USER' | 'ADMIN';
        orgId: string;
        id: string;
        sendEmail?: boolean;
      };
    } catch (err) {
      return false;
    }
  }

  /**
   * An invitation that was mailed is for the address it was mailed to. Opened
   * in a browser signed in to another account, it read "expired, already used,
   * or you are already a member", and anyone the mail was forwarded to could
   * join with it. A copied link names no one (the form sends no address), so
   * it stays open to whoever it is given to.
   */
  public invitationIsForAnotherAddress(
    invite: { email?: string; sendEmail?: boolean },
    email: string
  ) {
    if (!invite.sendEmail || !invite.email) {
      return false;
    }
    return !invitedAddress(invite, email);
  }

  // The invitation a person who has just signed up or signed in joins with:
  // a mailed one only at its own address, as on the join page, or a
  // forwarded mail let anyone in through the sign-up form or Google.
  private invitationToJoin(invite: TeamInvite | undefined, email?: string | null) {
    if (!invite || typeof invite === 'boolean') {
      return false;
    }
    return this.invitationIsForAnotherAddress(invite, email || '') ? false : invite;
  }

  /**
   * A Google or Apple person with no way in of their own yet, at an address
   * that has an account with a password.
   *
   * - The provider owns the address (providerOwnsAddress) and the account was
   *   confirmed: the provider is connected to it and they are signed in; a
   *   mail tells the owner.
   * - The provider owns the address and nobody confirmed the account: it goes
   *   to them - connected, the password whoever registered chose removed,
   *   every other session ended. Otherwise a stranger who registered the
   *   address first would keep a way in (pre-account takeover).
   * - Otherwise nobody is signed in: `passwordAccount`, as before.
   *
   * `null`: no such account, carry on as before. Only a verified address is
   * looked up, so only its owner learns the account exists.
   */
  private async signInToPasswordAccount(
    provider: Provider,
    identity: ProviderIdentity
  ): Promise<{ user: User } | { passwordAccount: true } | null> {
    const email = identity.email?.toLowerCase();
    if (!email || identity.verified !== true || !identity.id) {
      return null;
    }
    const account = await this._userService.getUserByEmail(email);
    if (!account) {
      return null;
    }
    if (!providerOwnsAddress(provider, identity)) {
      return { passwordAccount: true };
    }
    // A suspended account gets no session (jwt() says so) and nothing
    // connected to it.
    if (account.suspendedAt) {
      return { user: account };
    }

    // Whether the account was confirmed is read under the account's lock,
    // in the same transaction that connects the provider: the mail is for an
    // account someone confirmed and was using.
    let outcome: { wasConfirmed: boolean; connected: boolean };
    try {
      outcome = await this._userService.connectToPasswordAccount(
        account.id,
        provider,
        identity.id,
        email
      );
    } catch (e: any) {
      // Two sign-ins at once: the other one connected it first.
      if (e?.code !== 'P2002') {
        throw e;
      }
      outcome = { wasConfirmed: false, connected: false };
    }
    const wasConfirmed = outcome.wasConfirmed && outcome.connected;
    await bustAuthContextCache(account.id);
    const user = await this._userService.getUserByProvider(identity.id, provider);
    if (!user) {
      throw new Error('Connected sign-in not found');
    }

    if (wasConfirmed) {
      const label = providerLabel(provider);
      const lang = accountLang(account);
      const mail = authEmails.signInConnected[lang];
      await this._emailService
        .sendEmailSync(
          account.email,
          mail.subject(label),
          mail.html(label, `${process.env.FRONTEND_URL}/settings`),
          undefined,
          authEmailFooter[lang]
        )
        .catch((err: any) => {
          // The sign-in stands; the mail is the owner's notice, logged.
          this._logger.error(`connected mail not sent: ${err?.message}`);
        });
    }
    return { user };
  }

  // `organizationId` only for an account made here: the sign-up's audit row
  // names it.
  private async loginOrRegisterProvider(
    provider: Provider,
    body: CreateOrgUserDto,
    ip: string,
    userAgent: string,
    invite?: TeamInvite,
    lang?: EmailLang
  ): Promise<{ user: User; organizationId?: string }> {
    const providerInstance = this._providerManager.getProvider(provider);
    const providerUser = await providerInstance.getUser(body.providerToken);

    // A provider that could not verify the token may still answer with an
    // object: the wallet provider returned { id: '' }, which signed every bad
    // signature into one shared account. No id, no user.
    if (!providerUser || !providerUser.id) {
      throw new Error('Invalid provider token');
    }

    const user = await this._userService.getUserByProvider(
      providerUser.id,
      provider
    );
    if (user) {
      return { user };
    }

    // An account with a password at the address: never a second account for
    // the same person (the form is reached after the check below, but the
    // token can be sent here directly).
    const existing = await this.signInToPasswordAccount(
      provider,
      providerUser as ProviderIdentity
    );
    if (existing && 'user' in existing) {
      return { user: existing.user };
    }
    if (existing) {
      throw new Error('Email already exists');
    }

    // Only an address the provider verified counts as owned: it is what lets
    // a new account in while sign-ups are closed, and what claims a plan
    // promised to the address.
    // Only a positive "verified" counts: a provider that does not say is not
    // trusted with someone else's promise.
    const ownedEmail = providerUser.verified === true ? providerUser.email : null;
    const create = await this.admit(provider, ownedEmail, async () => {
      const made = await this._organizationService.createOrgAndUser(
        {
          company: body.company,
          email: providerUser.email,
          password: '',
          provider,
          providerId: providerUser.id,
          termsAccepted: body.termsAccepted,
          datafast_visitor_id: body.datafast_visitor_id,
          region: body.region,
          signupSource: body.signupSource,
          signupMedium: body.signupMedium,
          signupCampaign: body.signupCampaign,
          signupOffer: body.signupOffer,
        },
        ip,
        userAgent,
        lang
      );
      await this._subscriptionService?.applyPendingGrant(made.id, ownedEmail);
      // The provider signed the person in, so the account is active now: an
      // offer link needs no proof of the address, only an active account.
      await this._subscriptionService?.applySignupOffer(made.id);
      return made;
    }, invite);

    this._track('register', providerUser.email, body.datafast_visitor_id).catch(
      (err) => {}
    );

    try {
      if (providerInstance?.postRegistration) {
        await providerInstance.postRegistration(body.providerToken, create.id);
      }
    } catch (err) {
      // Don't fail registration if postRegistration fails
    }

    return { user: create.users[0].user as User, organizationId: create.id };
  }

  private async _track(
    name: string,
    email: string,
    datafast_visitor_id: string
  ) {
    if (email && datafast_visitor_id && process.env.DATAFAST_API_KEY) {
      try {
        await fetch('https://datafa.st/api/v1/goals', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.DATAFAST_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            datafast_visitor_id: datafast_visitor_id,
            name: name,
            metadata: {
              email,
            },
          }),
        });
      } catch (err) {}
    }
  }

  // The form says what happened. It used to answer "we have sent you an
  // email" to every address, so someone with no account, or one who signs
  // in with Google, waited for a mail that never came. Hiding which
  // addresses have accounts protected nothing: registration already answers
  // "Email already exists", and the endpoint is rate limited (3 per 15 min).
  async forgot(email: string, requested: EmailLang = 'en'): Promise<ForgotResult> {
    // The account a password signs in to: one made with a password, or one
    // made with Google or Apple whose owner set a password in Settings.
    const user = await this._userService.getUserWithPasswordAtAddress(email);
    if (!user) {
      return { forgot: false, reason: 'no_account' };
    }
    if (user.providerName !== Provider.LOCAL && !user.password) {
      return { forgot: false, reason: 'provider', provider: user.providerName };
    }

    const resetValues = this.resetToken(user);

    // Awaited, so a mail that could not be sent is an error on the form, not
    // a silent "sent". Equal answer times would hide nothing now that the
    // answer names its reason.
    // SES would take the mail and drop it; the form said "sent" and nothing
    // came.
    if (await isUndeliverable(user.email)) {
      return { forgot: false, reason: 'undeliverable' };
    }

    const lang = accountLang(user, requested);
    const reset = authEmails.resetPassword[lang];
    const sent = await this._emailService
      .sendEmailSync(
        user.email,
        reset.subject,
        reset.html(`${process.env.FRONTEND_URL}/auth/forgot/${resetValues}`),
        undefined,
        authEmailFooter[lang]
      )
      .catch((err) => {
        new Logger('AuthService').error(`reset mail not sent: ${err?.message}`);
        return false;
      });
    return sent ? { forgot: true } : { forgot: false, reason: 'send_failed' };
  }

  async forgotReturn(body: ForgotReturnPasswordDto) {
    const user = AuthChecker.verifyJWT(body.token) as {
      id: string;
      tokenVersion?: number;
      expires: string;
      purpose?: string;
    };
    // Only a reset link resets. A session token carries the current
    // tokenVersion and no `expires`, so the session cookie or the app's token
    // set a new password without the old one.
    if (user.purpose !== 'reset' || !user.expires) {
      return false;
    }
    if (dayjs(user.expires).isBefore(dayjs())) {
      return false;
    }

    // Single-use check. A token minted before this change carries no
    // tokenVersion, and those are refused rather than trusted: they live at
    // most twenty minutes and a deploy takes longer than that, so failing
    // closed costs nothing and avoids leaving the old reusable shape valid.
    const current = await this._userService.getUserById(user.id);
    if (
      !current ||
      typeof user.tokenVersion !== 'number' ||
      current.tokenVersion !== user.tokenVersion
    ) {
      return false;
    }

    const updated = await this._userService.updatePassword(
      user.id,
      body.password,
      user.tokenVersion
    );
    if (!updated) {
      return false;
    }
    // The reset link went to the address, so it proves the address as well
    // as the activation link does. An account nobody activated (someone else
    // signed up with this address first) becomes the owner's: their password,
    // active, with any plan promised to the address.
    if (!current.activated) {
      await this._userService.activateUser(user.id);
    }
    // Also on an active account: a plan whose delivery failed after the
    // activation (the database between two writes) arrives with this proof.
    await this.applyGrantOnProof(user.id, current.email);
    // updatePassword bumped tokenVersion; drop the cached auth context so the
    // new version is enforced on the very next request (not up to 30s later).
    await bustAuthContextCache(user.id);
    return true;
  }

  // The address is proven (activation or reset link): a plan promised to it
  // goes to the organisation the account owns.
  private async applyGrantOnProof(userId: string, email: string) {
    if (!this._subscriptionService) return;
    const orgs = await this._organizationService.getOrgsByUserId(userId);
    const own = orgs.find((o: any) =>
      o.users?.some((u: any) => u.role === 'SUPERADMIN' && !u.disabled)
    );
    if (own) {
      await this._subscriptionService.applyPendingGrant(own.id, email);
      // The organisation was made through an offer link: its plan waited for
      // the account to become active, as a promised plan does.
      await this._subscriptionService.applySignupOffer(own.id);
    }
  }

  // Sign-up leaves a secret with the browser (the controller's cookie) and
  // its hash here, for as long as it takes someone to find the mail.
  private async rememberWhoRegistered(userId: string) {
    const proof = randomBytes(32).toString('hex');
    try {
      await ioRedis.set(
        `reg-proof:${userId}`,
        createHash('sha256').update(proof).digest('hex'),
        'EX',
        REGISTRATION_PROOF_TTL_SECONDS
      );
      return proof;
    } catch {
      // Not remembered: the activation link will ask for a password.
      return undefined;
    }
  }

  private async registeredInThisBrowser(userId: string, proof?: string) {
    if (!proof) return false;
    try {
      const stored = await ioRedis.get(`reg-proof:${userId}`);
      if (!stored) return false;
      const given = createHash('sha256').update(proof).digest('hex');
      return (
        stored.length === given.length &&
        timingSafeEqual(Buffer.from(stored), Buffer.from(given))
      );
    } catch {
      return false;
    }
  }

  // `tokenVersion` makes the link single-use without storing anything:
  // updatePassword increments it, so the same link stops verifying the moment
  // it is redeemed. Without this the token was a bare {id, expires} JWT that
  // nothing could mark as spent, and a leaked link stayed usable for the full
  // twenty minutes — including *after* the victim had reset their own
  // password, which handed the account to whoever else held the link.
  private resetToken(user: Pick<User, 'id' | 'tokenVersion'>) {
    return AuthChecker.signJWT(
      {
        id: user.id,
        tokenVersion: user.tokenVersion,
        expires: dayjs().add(20, 'minutes').format('YYYY-MM-DD HH:mm:ss'),
        purpose: 'reset',
      },
      { expiresIn: '20m' }
    );
  }

  // The account an activation link names, still waiting to be activated.
  // `false`: already active (a plan that did not arrive the first time gets
  // another chance). Throws ACTIVATION_LINK_INVALID for anything else.
  private async activationTarget(code: string): Promise<User | false> {
    // A mangled activation code must read as "this link is not valid", not as
    // a server error: verifyJWT throws on a bad signature, and mail clients do
    // mangle links (wrapping, tracking rewrites).
    let claims: {
      id: string;
      activated: boolean;
      email: string;
      purpose?: string;
    };
    try {
      claims = AuthChecker.verifyJWT(code) as typeof claims;
    } catch (err) {
      // Distinct from "already activated" (false): the page told everyone
      // with a mangled or expired link that their account was active.
      throw new Error(ACTIVATION_LINK_INVALID);
    }
    // Only an activation link activates: a session or reset token carries no
    // `activated` and read as one.
    if (claims.purpose !== 'activate') {
      throw new Error(ACTIVATION_LINK_INVALID);
    }
    if (!claims.id || claims.activated) {
      return false;
    }
    const user = await this._userService.getUserByEmail(claims.email);
    // A link minted for another account that once had this address (gone,
    // signed up again) activates nothing.
    if (!user || user.id !== claims.id) {
      throw new Error(ACTIVATION_LINK_INVALID);
    }
    if (user.activated) {
      // Opened again: a plan that did not arrive the first time (the
      // database failed after the activation) gets another chance.
      await this.applyGrantOnProof(user.id, user.email);
      return false;
    }
    return user;
  }

  // The link proves who owns the address, not who typed the password. Anyone
  // can sign up with someone else's address and their own password; the
  // owner, expecting our mail (an invitation, a plan promised to them), opens
  // the link, and the account they then use would open with the stranger's
  // password. Opened in the browser the sign-up was made in, it is one
  // person: the account is activated and signed in. Anywhere else nothing is
  // written yet: the page asks for the password chosen at sign-up
  // (activateWithPassword), or lets the holder of the link choose a new one
  // (activateAndChoosePassword). The link alone, or the password alone,
  // never activates the account with a password someone else chose.
  async activate(
    code: string,
    tracking: string,
    proof?: string
  ): Promise<string | false | { signIn: string }> {
    const user = await this.activationTarget(code);
    if (!user) {
      return false;
    }
    if (!(await this.registeredInThisBrowser(user.id, proof))) {
      return { signIn: user.email };
    }
    await this._userService.activateUser(user.id);
    await this.applyGrantOnProof(user.id, user.email);
    this._track('register', user.email, tracking).catch((err) => {});
    // No newsletter auto-enroll: marketing email needs its own opt-in
    // consent (UK GDPR/PECR); registration alone is not that consent.
    // Sign the DB user, not the decoded activation token: the decoded
    // payload carries exp/iat and jsonwebtoken refuses to re-sign it
    // with expiresIn.
    return this.jwt({ ...user, activated: true });
  }

  // The link opened in another browser, with the password chosen at sign-up:
  // activates and signs in. Counts towards the same lockout as signing in.
  async activateWithPassword(
    code: string,
    password: string,
    tracking: string
  ): Promise<string | false> {
    const user = await this.activationTarget(code);
    if (!user) {
      return false;
    }
    const failuresKey = `login_failures:${user.email.toLowerCase()}`;
    const failures = Number((await ioRedis.get(failuresKey)) || 0);
    if (failures >= MAX_LOGIN_FAILURES) {
      throw new Error(
        LOGIN_LOCKED_OUT
      );
    }
    const matches =
      typeof password === 'string' &&
      password.length > 0 &&
      (await AuthChecker.comparePassword(
        password,
        user.password || unknownUserHash()
      ));
    if (!matches || !user.password) {
      const total = await ioRedis.incr(failuresKey);
      if (total === 1 || (await ioRedis.ttl(failuresKey)) < 0) {
        await ioRedis.expire(failuresKey, LOGIN_LOCKOUT_WINDOW_SECONDS);
      }
      throw new Error(ACTIVATION_WRONG_PASSWORD);
    }
    if (
      !(await this._userService.activateWithCheckedPassword(
        user.id,
        user.password
      ))
    ) {
      // A new password was chosen through the link at the same moment.
      throw new Error(ACTIVATION_WRONG_PASSWORD);
    }
    await ioRedis.del(failuresKey);
    await bustAuthContextCache(user.id);
    await this.applyGrantOnProof(user.id, user.email);
    this._track('register', user.email, tracking).catch((err) => {});
    return this.jwt({ ...user, activated: true });
  }

  // The link opened in another browser by someone who did not sign up, or
  // does not remember the password: the account becomes active, loses the
  // password it was created with in the same write, and the holder of the
  // link chooses theirs.
  async activateAndChoosePassword(
    code: string,
    tracking: string
  ): Promise<false | { setPassword: string }> {
    const user = await this.activationTarget(code);
    if (!user) {
      return false;
    }
    const tokenVersion = await this._userService.activateWithoutPassword(
      user.id,
      randomBytes(32).toString('hex')
    );
    if (tokenVersion === null) {
      // Opened twice at once: the other one has the link.
      return false;
    }
    await bustAuthContextCache(user.id);
    await this.applyGrantOnProof(user.id, user.email);
    this._track('register', user.email, tracking).catch((err) => {});
    return { setPassword: this.resetToken({ id: user.id, tokenVersion }) };
  }

  async resendActivationEmail(email: string, requested: EmailLang = 'en') {
    const user = await this._userService.getUserByEmail(email);

    if (!user) {
      throw new Error('User not found');
    }

    if (user.activated) {
      throw new Error('Account is already activated');
    }

    // A typo in the sign-up address bounces the first activation mail and
    // SES drops every later one; say so instead of "sent".
    if (await isUndeliverable(user.email)) {
      throw new UndeliverableAddressError();
    }

    const jwt = this.activationToken(user);

    const lang = accountLang(user, requested);
    const activation = authEmails.activation[lang];
    await sendActivationMail(
      this._emailService,
      user.email,
      activation.subject,
      activation.html(`${process.env.FRONTEND_URL}/auth/activate/${jwt}`),
      authEmailFooter[lang]
    );

    return true;
  }

  // CSRF state: random value stored in Redis at link time, consumed exactly
  // once in checkExists. The `auth-` prefix is what the frontend social
  // callback page uses to tell a login redirect from a channel-connect one.
  //
  // The state is also tied to the browser that asked for the link: Redis
  // keeps a nonce the controller hands that browser in a cookie. Without it
  // anyone could start a sign-in with their own Google account, stop at the
  // callback and send the link on — the victim's browser finished it and was
  // signed in to the attacker's account, or registered an account the
  // attacker can sign in to.
  //
  // A browser that already has a nonce keeps it: a second tab used to replace
  // the cookie, and the sign-in started in the first one was refused when it
  // came back. Each link still has a state of its own, spent once.
  async oauthLink(provider: string, query?: any, browserNonce?: string) {
    // Build the link before persisting the state. The old order wrote the Redis
    // key first, so every request that then failed — unknown provider, provider
    // not configured — still left a key behind for its full 10-minute TTL, one
    // per request, for anyone walking the URL.
    const providerInstance = this._providerManager.getProvider(provider);
    const state = `auth-${randomBytes(16).toString('hex')}`;
    const link = await providerInstance.generateLink(query, state);
    const nonce = /^[0-9a-f]{32}$/.test(browserNonce || '')
      ? browserNonce!
      : randomBytes(16).toString('hex');
    await ioRedis.set(`auth-state:${state}`, nonce, 'EX', 600);
    // The campaign the visitor came from waits beside the state while they
    // are at the provider, so nothing has to be stored in their browser.
    const source = signupSourceFromParams(query);
    if (Object.keys(source).length) {
      await ioRedis
        .set(`auth-source:${state}`, JSON.stringify(source), 'EX', 600)
        .catch((): null => null);
    }
    return { link, nonce };
  }

  /**
   * Settings → Sign-in methods → Connect: the link to the provider for a
   * signed-in person. Its state starts with `auth-link-` (the callback page
   * sends it back to Settings instead of the sign-in pages) and remembers
   * whose account it is for; the nonce in the browser's cookie ties it to the
   * browser that asked, as for signing in.
   */
  async connectLink(provider: string, userId: string) {
    if (!CONNECTABLE_PROVIDERS.includes(provider)) {
      throw new Error('Unknown provider');
    }
    const providerInstance = this._providerManager.getProvider(provider);
    const state = `${CONNECT_STATE_PREFIX}${randomBytes(16).toString('hex')}`;
    const link = await providerInstance.generateLink({}, state);
    const nonce = randomBytes(16).toString('hex');
    await ioRedis.set(
      `auth-connect:${state}`,
      JSON.stringify({ nonce, userId, provider }),
      'EX',
      600
    );
    return { link, nonce };
  }

  /**
   * The person is back from the provider: the account it signed in to
   * becomes a way in to theirs. Refused when the state is spent, belongs to
   * another browser or another account, or when that provider account
   * already signs in to a different Postra account (one way in, one account).
   */
  async connectFinish(
    provider: string,
    code: string,
    state: string,
    nonce: string | undefined,
    user: Pick<User, 'id' | 'email'> & { language?: string | null },
    requested: EmailLang = 'en'
  ): Promise<'connected' | 'already' | 'taken'> {
    const raw = state?.startsWith(CONNECT_STATE_PREFIX)
      ? await ioRedis.getdel(`auth-connect:${state}`)
      : null;
    let stored: { nonce?: string; userId?: string; provider?: string } = {};
    try {
      stored = raw ? JSON.parse(raw) : {};
    } catch {
      stored = {};
    }
    if (
      !stored.nonce ||
      !nonce ||
      stored.nonce !== nonce ||
      stored.userId !== user.id ||
      stored.provider !== provider
    ) {
      throw new Error('Invalid or expired state');
    }

    const providerInstance = this._providerManager.getProvider(provider);
    const token = await providerInstance.getToken(code);
    const identity = await providerInstance.getUser(token);
    if (!identity || !identity.id) {
      throw new Error('Invalid user');
    }
    const owner = await this._userService.getUserByProvider(
      identity.id,
      provider as Provider
    );
    if (owner) {
      return owner.id === user.id ? 'already' : 'taken';
    }
    try {
      await this._userService.linkIdentity(
        user.id,
        provider as Provider,
        identity.id,
        identity.email?.toLowerCase() || ''
      );
    } catch (e: any) {
      // The same provider account connected at the same moment elsewhere.
      if (e?.code === 'P2002') {
        const now = await this._userService.getUserByProvider(
          identity.id,
          provider as Provider
        );
        return now?.id === user.id ? 'already' : 'taken';
      }
      throw e;
    }
    await bustAuthContextCache(user.id);

    const label = providerLabel(provider);
    const lang = accountLang(user, requested);
    const mail = authEmails.signInConnectedFromSettings[lang];
    await this._emailService
      .sendEmailSync(
        user.email,
        mail.subject(label),
        mail.html(label, `${process.env.FRONTEND_URL}/settings`),
        undefined,
        authEmailFooter[lang]
      )
      .catch((err: any) => {
        this._logger.error(`connected mail not sent: ${err?.message}`);
      });
    return 'connected';
  }

  /**
   * Settings → Sign-in methods → Set a password, for an account without
   * one: the link goes to the account's address, so only its owner can add
   * a password, even from a session someone else took over. It opens the
   * password reset page.
   */
  async sendSetPasswordMail(
    userId: string,
    requested: EmailLang = 'en'
  ): Promise<
    'sent' | 'has_password' | 'address_taken' | 'undeliverable' | 'send_failed'
  > {
    const user = await this._userService.getUserById(userId);
    if (!user) {
      throw new Error('Invalid user');
    }
    if (user.password) {
      return 'has_password';
    }
    // Another account at this address signs in with a password: a password
    // here would open that one, never this.
    if (await this._userService.passwordAccountElsewhere(user.id, user.email)) {
      return 'address_taken';
    }
    if (await isUndeliverable(user.email)) {
      return 'undeliverable';
    }
    const lang = accountLang(user, requested);
    const mail = authEmails.setPassword[lang];
    const sent = await this._emailService
      .sendEmailSync(
        user.email,
        mail.subject,
        // `set=1`: the page says "Set a password", not "Forgot Password".
        mail.html(
          `${process.env.FRONTEND_URL}/auth/forgot/${this.resetToken(user)}?set=1`
        ),
        undefined,
        authEmailFooter[lang]
      )
      .catch((err: any) => {
        this._logger.error(`set-password mail not sent: ${err?.message}`);
        return false;
      });
    return sent ? 'sent' : 'send_failed';
  }

  async checkExists(
    provider: string,
    code: string,
    redirectUri?: string,
    state?: string,
    nonce?: string,
    invite?: TeamInvite
  ) {
    // GETDEL: read and consume in one step. A get followed by a del let two
    // requests racing with the same state both through (2.2.11).
    const stateKey = state ? `auth-state:${state}` : '';
    const stored = stateKey ? await ioRedis.getdel(stateKey) : null;
    const source = state
      ? await ioRedis.getdel(`auth-source:${state}`).catch((): null => null)
      : null;
    if (!stored || !nonce || stored !== nonce) {
      throw new Error('Invalid or expired state');
    }

    const providerInstance = this._providerManager.getProvider(provider);
    const token = await providerInstance.getToken(code, redirectUri);
    const user = await providerInstance.getUser(token);
    // No id, no user: a lookup by an undefined id is a lookup without one,
    // and answers with the first account of that provider.
    if (!user || !user.id) {
      throw new Error('Invalid user');
    }
    const checkExists = await this._userService.getUserByProvider(
      user.id,
      provider as Provider
    );
    if (checkExists) {
      return {
        jwt: await this.jwt(checkExists),
        language: checkExists.language,
      };
    }

    // An account made with a password at the same address: signed in when
    // the provider owns the address, otherwise the page says to use the
    // password instead of offering to sign up again.
    const email = user.verified === true ? user.email?.toLowerCase() : undefined;
    const existing = await this.signInToPasswordAccount(
      provider as Provider,
      user as ProviderIdentity
    );
    if (existing && 'user' in existing) {
      return {
        jwt: await this.jwt(existing.user),
        language: existing.user.language,
      };
    }
    if (existing) {
      return { passwordAccount: true as const };
    }

    // Whether this new account may be made, so the sign-up page shows the
    // form or "Sign-ups are closed" before anyone fills it in.
    return {
      token,
      canRegister: await this.canRegister(
        provider,
        user.verified === true ? user.email : null,
        invite
      ),
      // Handed back to the sign-up form, which sends it with the form.
      signup: readSignupSource(source),
      // Shown on the form: which account the person is finishing sign-up with.
      email,
    };
  }

  /**
   * Sign-in from the mobile app with the ID token its native Google sign-in
   * returned. An account made with a password and the same address is not
   * the Google account, as on the web, so the address alone never signs
   * anyone in; the app is told so (`password_account`), because "no account"
   * sent people who have one to sign up again. Only the owner of the address
   * learns it: Google has verified that the person holding the token
   * controls it. Without `create` only an existing account signs in (the
   * Android app and older iOS builds: no sign-ups there, Google Play
   * Payments policy); with it a new account is made, as on the web.
   */
  async googleNativeLogin(
    idToken: string,
    create?: NativeSignUp
  ): Promise<NativeSignInResult> {
    const google = await this._providerManager
      .getProvider(Provider.GOOGLE)
      .verifyIdToken?.(idToken);
    if (!google) {
      return { error: 'invalid' };
    }
    // verifyIdToken refuses an address Google has not verified.
    return this.nativeSignIn(
      Provider.GOOGLE,
      { ...google, verified: true },
      create
    );
  }

  /**
   * Sign in with Apple from the iOS app: the identity token checked against
   * Apple's keys and the nonce the app made (apple.provider.ts). The
   * one-time authorization code is traded for Apple's refresh token, kept
   * encrypted only so that deleting the account can revoke the sign-in.
   */
  async appleNativeLogin(
    body: { identityToken: string; nonce: string; authorizationCode?: string },
    create?: NativeSignUp
  ): Promise<NativeSignInResult> {
    if (!appleSignInEnabled()) {
      return { error: 'invalid' };
    }
    const apple = await verifyAppleIdentityToken(body.identityToken, body.nonce);
    if (!apple) {
      return { error: 'invalid' };
    }
    const result = await this.nativeSignIn(Provider.APPLE, apple, create);
    // Every sign-in stores the newest refresh token, so the one revoked at
    // deletion is never one Apple has already replaced.
    if ('jwt' in result && body.authorizationCode) {
      try {
        const refresh = await exchangeAppleCode(body.authorizationCode);
        if (refresh) {
          await this._userService.setAppleRefreshToken(
            result.user.id,
            encryptSecret(refresh)
          );
        }
      } catch (e: any) {
        // The sign-in stands; only revocation at deletion would miss it.
        this._logger.warn(`Apple code exchange failed: ${e?.message}`);
      }
    }
    return result;
  }

  // The account a verified identity from the app belongs to, or a new one
  // when the app asked for it (the person ticked the terms and named the
  // workspace, as on the web sign-up form). The gate is the web's: while
  // sign-ups are closed only a promised address gets in.
  private async nativeSignIn(
    provider: Provider,
    identity: ProviderIdentity,
    create?: NativeSignUp
  ): Promise<NativeSignInResult> {
    const user = await this._userService.getUserByProvider(
      identity.id,
      provider
    );
    if (user) {
      return { jwt: await this.jwt(user), user, created: false };
    }
    const email = identity.email.toLowerCase();
    const existing = await this.signInToPasswordAccount(provider, identity);
    if (existing && 'user' in existing) {
      return { jwt: await this.jwt(existing.user), user: existing.user, created: false };
    }
    const other = await this._userService.getOtherAccountProvider(
      email,
      provider
    );
    if (other) {
      return other === Provider.LOCAL
        ? { error: 'password_account' }
        : { error: 'other_account', provider: other };
    }
    if (!create) {
      return { error: 'no_account' };
    }
    const owned = identity.verified ? email : null;
    let made: Awaited<ReturnType<OrganizationService['createOrgAndUser']>>;
    try {
      made = await this.admit(provider, owned, async () => {
        const org = await this._organizationService.createOrgAndUser(
          {
            company: create.company,
            email,
            password: '',
            provider,
            providerId: identity.id,
            termsAccepted: true,
            region: 'UK',
            signupSource: 'app',
            signupMedium: create.platform,
          } as any,
          create.ip,
          create.userAgent,
          create.language
        );
        await this._subscriptionService?.applyPendingGrant(org.id, owned);
        return org;
      });
    } catch (e: any) {
      if (e?.message === 'Registration is disabled') {
        return { error: 'closed' };
      }
      throw e;
    }
    const createdUser = made.users[0].user as User;
    return {
      jwt: await this.jwt(createdUser),
      user: createdUser,
      created: true,
      organizationId: made.id,
    };
  }

  /**
   * Swap a freshly minted web token for one the native app can be signed out
   * of. The browser's token can live 30 days because logging out deletes the
   * cookie holding it; the app keeps its token in the Keychain, where signing
   * out left it valid for the rest of the month. This one expires
   * in a week and carries a session id the server can revoke on its own —
   * unlike `tokenVersion`, which would end the browser's session too.
   *
   * The claims are copied from the token we just issued, so the two clients
   * always agree on who the user is; only the lifetime and the id differ.
   */
  mobileJwt(webJwt: string): string {
    const { id, email, tokenVersion, sat, iat } = AuthChecker.verifyJWT(
      webJwt
    ) as {
      id: string;
      email: string;
      tokenVersion: number;
      sat?: number;
      iat?: number;
    };

    return AuthChecker.signJWT(
      { id, email, tokenVersion, sid: randomUUID(), sat: sat ?? iat },
      { expiresIn: MOBILE_TOKEN_EXPIRES_IN }
    );
  }

  /**
   * The same browser session after its administrator typed a good
   * authenticator code (admin-mfa.controller.ts). Same session id, sign-in
   * time and expiry, so signing out and the 30 days work as before; `mfa` is
   * when the code was checked, which auth.middleware asks for before it lets
   * the administrator flag through. The app's token never carries it
   * (mobileJwt copies named claims only): the panel is a web tool.
   */
  adminMfaJwt(currentJwt: string): string {
    const { id, email, tokenVersion, sid, sat, iat, exp } =
      AuthChecker.verifyJWT(currentJwt) as {
        id: string;
        email: string;
        tokenVersion: number;
        sid?: string;
        sat?: number;
        iat?: number;
        exp?: number;
      };
    const now = Math.floor(Date.now() / 1000);
    const left = exp ? exp - now : SESSION_MAX_AGE_SECONDS;
    if (left <= 0) {
      throw new HttpForbiddenException();
    }
    return AuthChecker.signJWT(
      {
        id,
        email,
        tokenVersion,
        sid: sid ?? randomUUID(),
        sat: sat ?? iat ?? now,
        mfa: now,
      },
      { expiresIn: left }
    );
  }

  /**
   * Extend a mobile session without starting a new one. The session id is kept
   * so that signing out still ends every token the app has been handed, however
   * many times it refreshed.
   */
  refreshMobileJwt(currentJwt: string): string {
    const { id, email, tokenVersion, sid, sat, iat } = AuthChecker.verifyJWT(
      currentJwt
    ) as {
      id: string;
      email: string;
      tokenVersion: number;
      sid?: string;
      sat?: number;
      iat?: number;
    };

    // The session ends 30 days after signing in, refreshed or not: every
    // refresh used to add a week, so a session in use never ended. A token
    // from before `sat` counts from when it was issued.
    const signedInAt = sat ?? iat ?? Math.floor(Date.now() / 1000);
    const left =
      signedInAt + SESSION_MAX_AGE_SECONDS - Math.floor(Date.now() / 1000);
    if (left <= 0) {
      throw new HttpForbiddenException();
    }

    return AuthChecker.signJWT(
      { id, email, tokenVersion, sid: sid ?? randomUUID(), sat: signedInAt },
      { expiresIn: Math.min(MOBILE_TOKEN_TTL_SECONDS, left) }
    );
  }

  /**
   * End the session the caller holds, app or browser, for as long as its token
   * could still be used. Older browser tokens have no id.
   */
  async endMobileSession(jwt: string | undefined): Promise<void> {
    if (!jwt) {
      return;
    }
    try {
      const { sid, exp } = AuthChecker.verifyJWT(jwt) as {
        sid?: string;
        exp?: number;
      };
      if (sid) {
        // At least the app's week: refresh keeps the session id and extends
        // the token, so a newer token of this session can outlive the one
        // signing out. A browser token lives longer and is never
        // refreshed: its own expiry.
        const left = exp ? exp - Math.floor(Date.now() / 1000) : 0;
        await revokeMobileSession(
          sid,
          Math.max(MOBILE_TOKEN_TTL_SECONDS, left)
        );
      }
    } catch {
      // An unreadable token cannot be revoked and does not need to be — it
      // fails the signature check on its next request anyway.
    }
  }

  // The activation link used to be the session token itself, so once the
  // account was activated the link signed in whoever held it for 30 days.
  // Its own token, refused as a session by auth.middleware.
  private activationToken(user: Pick<User, 'id' | 'email'>) {
    return AuthChecker.signJWT({
      id: user.id,
      email: user.email,
      activated: false,
      purpose: 'activate',
    });
  }

  private async jwt(user: User) {
    // Every way in (password, Google, activation link, the mobile app) ends
    // here, so a suspended account gets no session from any of them.
    if (user.suspendedAt) {
      throw new Error(ACCOUNT_SUSPENDED);
    }
    // Sign only the claims we actually need. auth.middleware re-resolves the
    // user (org, role, isSuperAdmin, activated) from the DB on every request
    // and never trusts token claims, so a fat token just meant a bigger cookie
    // and stale/leaked fields. `tokenVersion` is the revocation check (see the
    // column comment + auth.middleware).
    // `sid` lets signing out end this session on the server, not only by
    // deleting the cookie: a copied cookie kept working for the rest of its
    // 30 days.
    // `sat` (signed in at) carries into the app's token and its refreshes,
    // which end 30 days from here like this one.
    return AuthChecker.signJWT({
      id: user.id,
      email: user.email,
      tokenVersion: user.tokenVersion ?? 0,
      sid: randomUUID(),
      sat: Math.floor(Date.now() / 1000),
    });
  }
}
