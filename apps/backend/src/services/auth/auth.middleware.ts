import {
  HttpException,
  Injectable,
  NestMiddleware,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuditService } from '@gitroom/nestjs-libraries/database/prisma/audit/audit.service';
import { Request, Response, NextFunction } from 'express';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { User } from '@prisma/client';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { HttpForbiddenException } from '@gitroom/nestjs-libraries/services/exception.filter';
import {
  ioRedis,
  redisReady,
} from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  AUTH_CACHE_TTL_SECONDS,
  authContextCacheKey,
  bustAuthContextCache,
  claimLastOnlineWrite,
} from '@gitroom/nestjs-libraries/redis/auth-context.cache';
import {
  AuditActor,
  runWithAuditActor,
} from '@gitroom/nestjs-libraries/database/prisma/audit/audit.actor';
import {
  clearImpersonateCookie,
  setImpersonateCookie,
} from '@gitroom/backend/services/auth/impersonate.cookie';
import { clearSessionCookies } from '@gitroom/nestjs-libraries/services/auth/remove.auth';
import { isMobileSessionRevoked } from '@gitroom/nestjs-libraries/redis/mobile-session';
import { clientIpFromForwardedFor } from '@gitroom/nestjs-libraries/throttler/throttler.provider';
import {
  adminMfaFresh,
  adminMfaRequired,
} from '@gitroom/backend/services/auth/admin-mfa';

/**
 * Routes a session wearing someone else's identity may not reach.
 *
 * The admin surface acts on everybody, so reaching it from inside an
 * impersonated session means the action lands under the customer's name. The
 * one exception is `/user/impersonate`, which is how the session gets out.
 * Deleting the account is the customer's own decision and cannot be undone
 *; an organisation that has to go goes through the admin panel. Handing the
 * organisation to someone else is the owner's decision too.
 */
const FORBIDDEN_WHILE_IMPERSONATING = [
  '/admin',
  '/billing/add-subscription',
  '/user/delete',
  '/settings/transfer-ownership',
  // Money and keys: an admin looking at a customer's account must not charge
  // their card, change or cancel their plan, or rotate the keys their
  // integrations use, in their name. Refunds and cancellations go through
  // the admin panel, which is audited. The plan preview (prorate) stays open.
  '/billing/finish-trial',
  '/billing/subscribe',
  '/billing/cancel',
  '/billing/apply-discount',
  '/billing/portal',
  // Opening the plan screen creates a checkout in the customer's name, and
  // one click starts the single free trial their address gets. The Apple
  // routes bind a store purchase to the organisation.
  '/billing/embedded',
  '/billing/start-trial',
  '/billing/apple/offer',
  '/billing/apple/transaction',
  '/user/api-key/rotate',
  '/user/oauth-app/rotate-secret',
  // The ways in to the account: an admin must not add or remove them, or
  // mail a link to set a password, in the customer's name.
  '/user/sign-in-methods',
];

/**
 * Refusing a route while impersonating must not log the admin out.
 *
 * HttpForbiddenException is caught by the global filter, which clears the auth
 * cookie and answers 401 — right for "your session is not valid", and very
 * wrong here: opening /admin in a stale tab would end the admin's own session
 * on an account whose password they may not have. This one is a plain 403.
 */
class ImpersonationForbiddenException extends HttpException {
  constructor() {
    super('Not available while impersonating', 403);
  }
}

/**
 * The organization picked in this browser, or the account an admin is
 * impersonating, is gone (removed from it, membership disabled or deleted).
 * Running the request somewhere else instead put posts and channels into an
 * organization the page was not showing (upstream cb40ba13a). Refuse it,
 * clear the stale cookie and let the app reload into the default one. A plain
 * 403, not HttpForbiddenException: that one signs the person out.
 */
const refuseStaleSelection = (res: Response, clear: (res: Response) => void) => {
  clear(res);
  res.header('reload', 'true');
  res.status(403).send();
};

/**
 * These set the selection anew and do not depend on the old one, so a stale
 * cookie must not stop them (upstream 615bbd6d5 for joining).
 */
const PICKS_AN_ORGANIZATION = ['/user/change-org', '/user/join-org'];

// Re-exported so existing callers keep importing the buster from the middleware.
export { authContextCacheKey, bustAuthContextCache };

// Audit rows had no ip and no userAgent on any action; the columns
// existed and nothing filled them. The ip is the last X-Forwarded-For entry
// (what the ALB saw), as for throttling — the first one is whatever the
// client sent.
export const requestFingerprint = (req: Request) => ({
  ip: (
    clientIpFromForwardedFor(req.headers['x-forwarded-for'] as string) ||
    req.ip ||
    ''
  ).trim(),
  userAgent: (req.headers['user-agent'] as string) || '',
});

// Prisma's connection and pool errors (by name and code, without importing
// the runtime classes) and the socket errors under them.
const INFRA_PRISMA = new Set([
  'PrismaClientInitializationError',
  'PrismaClientRustPanicError',
]);
const INFRA_CODES = new Set([
  'P1001', // can't reach the database server
  'P1002', // the server timed out
  'P1008', // operation timed out
  'P1017', // the server closed the connection
  'P2024', // timed out fetching a connection from the pool
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
]);
// Since Prisma 7 the client talks to Postgres through node-postgres, and a
// database whose host does not answer at all (the instance stopped or lost,
// its zone gone) arrives as node-postgres's own plain Error, with no code and
// no Prisma name. Only a refused connection gets a Prisma code (P1001).
// These went unrecognised: with the staging database stopped, every signed-in
// customer was answered 401 and signed out (drill 2026-12-25). The messages
// are checked against the installed driver in auth.middleware.outage.spec.ts.
const INFRA_PG_MESSAGES = [
  'Connection terminated due to connection timeout', // the host did not answer
  'Connection terminated unexpectedly', // the connection was cut
  'timeout exceeded when trying to connect', // the pool waited for a connection
  'Client has encountered a connection error and is not queryable',
];
// What Postgres says while it shuts down or starts, and when it is full.
const INFRA_PG_STATES = new Set([
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now: starting up or shutting down
  '53300', // too_many_connections
]);
// The driver adapter's own names for a database it could not talk to.
const INFRA_ADAPTER_KINDS = new Set([
  'DatabaseNotReachable',
  'ConnectionClosed',
  'SocketTimeout',
  'TooManyConnections',
]);
export const isInfrastructureFailure = (err: unknown): boolean => {
  const e = err as {
    name?: string;
    code?: string;
    errorCode?: string;
    message?: unknown;
    meta?: { driverAdapterError?: { cause?: { kind?: string; code?: string } } };
    cause?: unknown;
  };
  if (!e || typeof e !== 'object') return false;
  if (INFRA_PRISMA.has(e.name || '')) return true;
  if (INFRA_CODES.has(e.code || '') || INFRA_CODES.has(e.errorCode || '')) return true;
  if (INFRA_PG_STATES.has(e.code || '')) return true;
  const adapter = e.meta?.driverAdapterError?.cause;
  if (adapter) {
    if (INFRA_ADAPTER_KINDS.has(adapter.kind || '')) return true;
    if (adapter.kind === 'postgres' && INFRA_PG_STATES.has(adapter.code || '')) return true;
  }
  if (
    typeof e.message === 'string' &&
    INFRA_PG_MESSAGES.some((m) => (e.message as string).startsWith(m))
  ) {
    return true;
  }
  return !!e.cause && e.cause !== err && isInfrastructureFailure(e.cause);
};

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(
    private _organizationService: OrganizationService,
    private _userService: UsersService,
    @Optional() private _audit?: AuditService
  ) {}
  async use(req: Request, res: Response, next: NextFunction) {
    let actor: AuditActor = {};
    const auth = req.headers.auth || req.cookies.auth;
    if (!auth) {
      throw new HttpForbiddenException();
    }
    let verified = false;
    try {
      // Verify the JWT signature only. Never trust authorization-relevant
      // claims (id, isSuperAdmin, activated) from the token body — always
      // re-resolve the user from the database using the id.
      const payload = AuthService.verifyJWT(auth) as User | null;
      // An explicit header wins over the cookie. The browser never
      // sends one in production — the cookie is HttpOnly, and server-side
      // fetches copy the cookie into it — so for the web nothing changes. The
      // mobile app selects its organization with the header, but its native
      // HTTP client also keeps the year-long cookie from /user/change-org; with
      // the cookie first, every switch served the PREVIOUS organization's
      // channels and posts until change-org overwrote it (measured 2026-09-24:
      // cookie A + header B → organization A).
      const orgHeader = req.headers.showorg;
      const orgCookie = req.cookies.showorg;

      // A non-string id (an object such as { not: '' }) is a Prisma filter:
      // the user lookup below is findFirst and would match the first user
      // (upstream a5affe62c, "jwt bypass"). Only a string id is a session.
      if (!payload?.id || typeof payload.id !== 'string') {
        throw new HttpForbiddenException();
      }

      // A link from a mail is not a session. A password-reset token carried
      // the same id and tokenVersion a session does, so a leaked, unused
      // reset link signed its holder in for 30 days. Those links
      // carry `expires`, and from now on a `purpose`.
      if ((payload as any).purpose || (payload as any).expires) {
        throw new HttpForbiddenException();
      }
      // From here on the token itself is good: a failure is ours, not the
      // session's (see the catch below).
      verified = true;

      // Mark the authenticated human as seen — the admin, when a session is
      // impersonating, since an admin looking around is not the customer being
      // active. Throttled to one write per user per window and never awaited.
      claimLastOnlineWrite(payload.id)
        .then((claimed) => {
          if (claimed) {
            return this._userService.touchLastOnline(payload.id!);
          }
          return undefined;
        })
        // Nothing about being seen is worth failing a request, or an
        // unhandled rejection, over.
        .catch((): undefined => undefined);

      const cacheKey = authContextCacheKey(payload.id);
      // Without a connection the cache is skipped, not waited for: the
      // database below answers the same question.
      const cached = redisReady()
        ? await ioRedis.get(cacheKey).catch((): null => null)
        : null;
      let user: User | null = null;
      let organization: any[] | null = null;
      if (cached) {
        try {
          ({ user, organization } = JSON.parse(cached));
        } catch {
          user = null;
          organization = null;
        }
      }

      if (!user) {
        user = (await this._userService.getUserById(payload.id)) as User | null;
      }

      if (!user) {
        throw new HttpForbiddenException();
      }

      if (!user.activated) {
        throw new HttpForbiddenException();
      }

      // Suspended by a Postra administrator: no session works, whatever it
      // carries (the suspension also bumps tokenVersion).
      if (user.suspendedAt) {
        throw new HttpForbiddenException();
      }

      // Revocation gate: a token is only valid while its version matches the
      // user's current one. A password reset bumps user.tokenVersion (and busts
      // the authctx cache), so every JWT issued beforehand — including a
      // stolen/leaked one — stops here. Tokens minted before this column
      // existed carry no version and are treated as stale (one forced re-login).
      if ((payload as any).tokenVersion !== user.tokenVersion) {
        throw new HttpForbiddenException();
      }

      // Second revocation gate, per session. A token carries a session id that
      // signing out puts on a deny list, so logging out actually ends that
      // session instead of leaving the token valid (the app's in the Keychain,
      // a browser cookie someone copied) for the rest of its life. One
      // session ends, not the user's others: signing out on the phone must not
      // end the tab they left open. Older browser tokens carry no `sid` and
      // skip this.
      const sid = (payload as any).sid as string | undefined;
      if (sid && (await isMobileSessionRevoked(sid))) {
        throw new HttpForbiddenException();
      }

      // Administrator powers need the second factor in this session when
      // ADMIN_TOTP_REQUIRED is on (admin-mfa.ts). Without it the request
      // carries a copy of the user with the flag down; the cached row below
      // keeps the real value.
      const adminElevated =
        !!user.isSuperAdmin &&
        (!adminMfaRequired() || adminMfaFresh(payload as any));
      const adminMfaPending = !!user.isSuperAdmin && !adminElevated;

      const impersonate = req.cookies.impersonate || req.headers.impersonate;
      if (adminElevated && impersonate) {
        const loadImpersonate = await this._organizationService.getUserOrg(
          impersonate
        );

        if (loadImpersonate) {
          const admin = user;
          user = loadImpersonate.user;
          delete user.password;

          // The session carries the target's own permissions, not the admin's.
          // Forcing isSuperAdmin=true here meant every `user.isSuperAdmin` gate
          // in the product kept opening while the identity behind the request
          // was the customer's — grant-admin, add-subscription and the debug
          // export all worked, and every audit row named the customer.
          // The real admin travels separately.
          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-expect-error
          req.impersonatedBy = admin.id;

          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-expect-error
          req.user = user;

          // @ts-ignore
          loadImpersonate.organization.users =
            loadImpersonate.organization.users.filter(
              (f) => f.userId === user.id
            );
          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-expect-error
          req.org = loadImpersonate.organization;

          // Routes match in any case (/User/delete is /user/delete to the
          // router), so the list has to as well.
          const path = (req.path || req.url || '').toLowerCase();
          if (FORBIDDEN_WHILE_IMPERSONATING.some((p) => path.startsWith(p))) {
            throw new ImpersonationForbiddenException();
          }

          // Sliding window: the impersonation lapses after inactivity rather
          // than running for a year.
          setImpersonateCookie(res, impersonate);

          runWithAuditActor(
            {
              userId: admin.id,
              impersonatedUserId: user.id,
              ...requestFingerprint(req),
            },
            () => {
              // Every change made in the customer's name is on the trail,
              // not only the actions on the audit list: deleting a post or a
              // webhook left just the start and the stop.
              if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method || 'GET')) {
                this._audit?.record({
                  action: 'admin.impersonated.request',
                  metadata: { method: req.method, path },
                });
              }
              next();
            }
          );
          return;
        }

        refuseStaleSelection(res, clearImpersonateCookie);
        return;
      }

      delete user.password;
      if (!organization) {
        organization = await this._organizationService.getOrgsByUserId(user.id);
        if (redisReady()) {
          await ioRedis
            .set(
              cacheKey,
              JSON.stringify({ user, organization }),
              'EX',
              AUTH_CACHE_TTL_SECONDS
            )
            .catch(() => {});
        }
      }
      organization = organization.filter((f: any) => !f.users[0].disabled);

      // Only the cookie, which only the browser sends on its own. The header
      // comes from the mobile app and from server-side page loads (they copy
      // the cookie into it); those keep the fallback below until the app
      // clears its saved choice on this answer.
      const pickingAnOrganization = PICKS_AN_ORGANIZATION.includes(
        (req.path || req.url || '').toLowerCase()
      );
      if (
        !orgHeader &&
        orgCookie &&
        !pickingAnOrganization &&
        !organization.some((org) => org.id === orgCookie)
      ) {
        refuseStaleSelection(res, (r) => clearSessionCookies(r, ['showorg']));
        return;
      }

      const setOrg =
        organization.find((org) => org.id === orgHeader) ||
        organization.find((org) => org.id === orgCookie) ||
        // No choice yet: prefer a paid organization over an empty one of
        // the member's own (upstream 5f6008bba).
        organization.find((org: any) => org.subscription) ||
        organization[0];

      // Every organisation of this person disabled (seats cut after a
      // downgrade): no organisation to act in, the same answer as before,
      // now on purpose rather than through a TypeError on `setOrg`.
      if (!setOrg) {
        throw new HttpForbiddenException();
      }

      if (!setOrg.apiKey) {
        await this._organizationService.updateApiKey(setOrg.id);
        // Next request must see the generated key, not the cached null.
        await bustAuthContextCache(user.id);
      }

      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-expect-error
      req.user = adminMfaPending
        ? { ...user, isSuperAdmin: false, adminMfaPending: true }
        : user;

      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-expect-error
      req.org = setOrg;

      actor = { userId: user.id, ...requestFingerprint(req) };
    } catch (err) {
      // An answer we chose stands as it is. Everything else — a JWT that will
      // not verify, a database that will not answer — becomes the forbidden
      // response, which also clears the session cookie.
      if (err instanceof HttpException) {
        throw err;
      }
      // A valid token whose check could not be finished because the database
      // did not answer (RDS restarting or failing over, the pool run dry, the
      // connection dropped) is not a bad session. Answering 401 cleared the
      // cookie and signed every active customer out at once; 503 keeps the
      // session for when it is back. Only those failures: any other
      // error stays the sign-out it always was, so a fault of ours cannot
      // leave someone on "try again" for good.
      if (verified && isInfrastructureFailure(err)) {
        throw new ServiceUnavailableException(
          'Postra is temporarily unavailable. Please try again in a moment.'
        );
      }
      throw new HttpForbiddenException();
    }
    runWithAuditActor(actor, next);
  }
}
