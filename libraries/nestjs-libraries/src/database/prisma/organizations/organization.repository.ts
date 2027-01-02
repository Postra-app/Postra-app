import type { Language } from '@gitroom/helpers/market/market';
import { withLiveSubscription } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/live.subscription';
import {
  PrismaRepository,
  PrismaTransaction,
  readInOneSnapshot,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import {
  planLimits,
  pricing,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { Role, ShortLinkPreference } from '@prisma/client';
import { Injectable } from '@nestjs/common';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { normalizeEmail } from '@gitroom/helpers/utils/email.normalize';
import { cleanSignupSource } from '@gitroom/helpers/utils/signup.source';
import { workspaceName } from './workspace.name';

// Launch market is the UK: a sign-up without an explicit ?region=pl (straight
// to /auth/register, the mobile app's link, Google) is a UK customer.
// The streak workflow wakes exactly a day after the last post and asks for a
// newer one. Only PUBLISHED counted, so a post scheduled exactly a day after
// the previous one was still publishing at that instant and a daily cadence
// lost its streak every day; a recurring post is one row that keeps its first
// publishDate, so it never counted past the first time (upstream acf6c2430).
// Counts posts due within the next few minutes and a recurring post's latest
// occurrence on its grid; never a time in the future.
export const STREAK_LOOKAHEAD_MS = 5 * 60_000;

export const lastStreakPostAt = (
  posts: Date[],
  recurring: Array<{ publishDate: Date; intervalInDays: number }>,
  now: number
): number | null => {
  const until = now + STREAK_LOOKAHEAD_MS;
  const dates = [
    ...posts.map((d) => d.getTime()),
    ...recurring
      .filter((p) => p.intervalInDays > 0)
      .map((p) => {
        const first = p.publishDate.getTime();
        const every = p.intervalInDays * 86_400_000;
        return first + Math.floor((until - first) / every) * every;
      }),
  ];
  return dates.length ? Math.min(Math.max(...dates), now) : null;
};

export const organizationRegion = (region?: string) =>
  region === 'PL' ? 'PL' : 'UK';

// The two stored columns of a new API key; the admin reads the
// key back through AuthService.apiKeyForDisplay.
const storedApiKey = () => {
  const { apiKey, apiKeyHash } = AuthService.newApiKey();
  return { apiKey, apiKeyHash };
};

// The key is shown to owners and admins only (users.controller `publicApi`),
// so one of them leaving the organisation, losing the admin role or being
// suspended takes the key with them: it is replaced in the same transaction
// as the change that ends their access. Only a key they had seen is replaced:
// a plain member never saw it, and replacing it breaks every integration.
export const ROLES_THAT_SEE_THE_API_KEY: Role[] = [Role.SUPERADMIN, Role.ADMIN];
export const replaceApiKeyIn = (
  tx: { organization: { update: (args: any) => Promise<unknown> } },
  orgId: string
) =>
  tx.organization.update({
    where: { id: orgId },
    data: { ...storedApiKey() },
    select: { id: true },
  });

@Injectable()
export class OrganizationRepository {
  constructor(
    private _organization: PrismaRepository<'organization'>,
    private _userOrg: PrismaRepository<'userOrganization'>,
    private _user: PrismaRepository<'user'>,
    private _oauthAuth: PrismaRepository<'oAuthAuthorization'>,
    private _transaction: PrismaTransaction
  ) {}

  async createMaxUser(id: string, name: string, saasName: string, email: string) {
    const org = await this._organization.model.organization.create({
      select: {
        id: true,
        apiKey: true,
      },
      data: {
        name: name ? `${name}###${id}` : `Unnamed User###${id}`,
        ...storedApiKey(),
        isTrailing: false,
        subscription: {
          create: {
            totalChannels: 1000000,
            subscriptionTier: 'ULTIMATE',
            isLifetime: true,
            period: 'YEARLY',
          },
        },
        users: {
          create: {
            role: Role.SUPERADMIN,
            user: {
              create: {
                activated: true,
                email: email
                  ? email.split('@').join(`+${saasName}@`)
                  : `${saasName}+` + makeId(10) + '@postra.co.uk',
                name: name ? `${name}###${id}` : `Unnamed User###${id}`,
                providerName: 'LOCAL',
                password: AuthService.hashPassword(makeSecureId(500)),
                timezone: 0,
              },
            },
          },
        },
      },
    });
    // The enterprise caller gets the key it will send, not the ciphertext.
    return { ...org, apiKey: AuthService.apiKeyForDisplay(org.apiKey) };
  }

  async getOrgByApiKey(api: string) {
    const org = await this._organization.model.organization.findFirst({
      where: {
        OR: [
          { apiKeyHash: AuthService.lookupHash(api) },
          // A row the secrets upgrade has not reached holds the key itself.
          ...(api && !api.startsWith('enc2::') ? [{ apiKey: api, apiKeyHash: null }] : []),
        ],
      },
      include: {
        subscription: {
          select: {
            subscriptionTier: true,
            totalChannels: true,
            isLifetime: true,
            // The credit cycle starts here; without it the public API and
            // MCP counted from the time of the request.
            createdAt: true,
            periodAnchor: true,
            deletedAt: true,
          },
        },
      },
    });
    return org && withLiveSubscription(org);
  }

  getCount() {
    return this._organization.model.organization.count();
  }

  /**
   * Only used to resolve an impersonation target.
   *
   * The impersonation branch in the auth middleware calls `next()` and returns
   * before the checks the normal path runs, so without these two conditions a
   * deactivated account, or a seat disabled by a downgrade, came back fully
   * operational — publishing included — as soon as an admin stepped into it
   *. The disabled-seat case is the realistic one: it is exactly the
   * state an admin would be looking into after reconcileTeamSeats.
   */
  async getUserOrg(id: string) {
    const membership = await this._userOrg.model.userOrganization.findFirst({
      where: {
        id,
        disabled: false,
        user: { activated: true },
      },
      select: {
        user: true,
        organization: {
          include: {
            users: {
              select: {
                id: true,
                disabled: true,
                role: true,
                userId: true,
              },
            },
            subscription: {
              select: {
                subscriptionTier: true,
                totalChannels: true,
                isLifetime: true,
                // The AI credit month; without them an
                // impersonated session counted from the time of the request.
                createdAt: true,
                periodAnchor: true,
                deletedAt: true,
                // Who bills the plan: /user/self and the Stripe checkout
                // routes read it from the request's organisation.
                appleOriginalTransactionId: true,
              },
            },
          },
        },
      },
    });
    return (
      membership && {
        ...membership,
        organization: withLiveSubscription(membership.organization),
      }
    );
  }

  getImpersonateUser(name: string) {
    // Accounts and organisations come and go while this list is read
    // (readInOneSnapshot).
    return readInOneSnapshot(this._transaction.model, (tx) =>
      tx.userOrganization.findMany({
        where: {
          OR: [
            {
              organizationId: {
                contains: name,
              },
            },
            {
              user: {
                OR: [
                  {
                    name: {
                      contains: name,
                    },
                  },
                  {
                    email: {
                      contains: name,
                    },
                  },
                  {
                    id: {
                      contains: name,
                    },
                  },
                ],
              },
            },
          ],
        },
        select: {
          id: true,
          organization: {
            select: {
              id: true,
            },
          },
          user: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
      })
    );
  }

  endTrialOffer(orgId: string) {
    return this._organization.model.organization.update({
      where: { id: orgId },
      data: { allowTrial: false },
    });
  }

  // The welcome mail goes out once per organisation. One statement decides
  // who sends it, so a webhook Stripe delivers twice, or a trial and a
  // payment arriving together, cannot both win.
  async claimWelcomeMail(orgId: string) {
    const { count } = await this._organization.model.organization.updateMany({
      where: { id: orgId, welcomeMailAt: null },
      data: { welcomeMailAt: new Date() },
    });
    return count === 1;
  }

  // The mail could not be handed over: the next occasion may send it.
  releaseWelcomeMail(orgId: string) {
    return this._organization.model.organization.updateMany({
      where: { id: orgId },
      data: { welcomeMailAt: null },
    });
  }

  updateApiKey(orgId: string) {
    return this._organization.model.organization.update({
      where: {
        id: orgId,
      },
      data: {
        ...storedApiKey(),
      },
    });
  }

  async getOrgsByUserId(userId: string) {
    const orgs = await this._organization.model.organization.findMany({
      where: {
        users: {
          some: {
            userId,
          },
        },
      },
      include: {
        users: {
          where: {
            userId,
          },
          select: {
            disabled: true,
            role: true,
          },
        },
        subscription: {
          select: {
            subscriptionTier: true,
            totalChannels: true,
            isLifetime: true,
            createdAt: true,
            // The AI credit month follows Stripe's billing anchor.
            periodAnchor: true,
            deletedAt: true,
            // Who bills the plan: /user/self and the Stripe checkout routes
            // read it from the request's organisation. Left out, a plan
            // Apple bills looked like any other and Stripe checkout opened.
            appleOriginalTransactionId: true,
          },
        },
      },
    });
    return orgs.map(withLiveSubscription);
  }

  async getOrgById(id: string) {
    return this._organization.model.organization.findUnique({
      where: {
        id,
      },
    });
  }

  // Active membership row for (user, org), or null. Used to authorize the
  // OAuth connect callback against the session user (see no.auth controller).
  // The membership of a session that is still good: the user is active, not
  // suspended, and the token's version is the current one (a logout
  // everywhere, a password change or a suspension bumps it).
  getSessionMembership(
    userId: string,
    organizationId: string,
    tokenVersion: number
  ) {
    return this._userOrg.model.userOrganization.findFirst({
      where: {
        userId,
        organizationId,
        disabled: false,
        user: { activated: true, suspendedAt: null, tokenVersion },
      },
    });
  }

  getUserOrgMembership(userId: string, organizationId: string) {
    return this._userOrg.model.userOrganization.findFirst({
      where: {
        userId,
        organizationId,
        disabled: false,
      },
    });
  }

  async addUserToOrg(
    userId: string,
    id: string,
    orgId: string,
    role: 'USER' | 'ADMIN'
  ) {
    const checkIfInviteExists = await this._user.model.user.findFirst({
      where: {
        inviteId: id,
      },
    });

    if (checkIfInviteExists) {
      return false;
    }


    // Already a member? The guard above only asks whether *this invite* has
    // been redeemed, so a second invite carries a different id, sails past it
    // and lands on the (userId, organizationId) unique constraint — an
    // unhandled 500. That is an ordinary situation:
    // someone says the mail never arrived, you send another, they click both.
    // Answer it the same way as a spent invite rather than letting the
    // database raise.
    const alreadyMember =
      await this._userOrg.model.userOrganization.findFirst({
        where: {
          userId,
          organizationId: orgId,
        },
      });

    if (alreadyMember) {
      return false;
    }

    const checkForSubscription =
      await this._organization.model.organization.findFirst({
        where: {
          id: orgId,
        },
        select: {
          subscription: true,
          isTrailing: true,
        },
      });

    // Seats are checked when an invite is sent, but sending one reserves
    // nothing: a Pro owner could send several and every one of them got in.
    // The plan's seats are counted again on joining.
    const tier: keyof typeof pricing =
      checkForSubscription?.subscription?.subscriptionTier ||
      (process.env.STRIPE_PUBLISHABLE_KEY ? 'FREE' : 'ULTIMATE');
    const seats = planLimits(
      tier,
      !!process.env.STRIPE_PUBLISHABLE_KEY && checkForSubscription?.isTrailing
    ).team_members;

    // The spent mark above lives in one field of the user who used the
    // invite, so their next invite overwrote it and the first link worked
    // again — for anyone, with the role it carried. One atomic
    // claim per invite, kept well past the link's one-hour life; two people
    // using one link at once cannot both get in either. Claimed only here, once
    // nothing else refuses the join, and released if the write fails.
    const claimed = await ioRedis.set(
      `invite-used:${id}`,
      userId,
      'EX',
      7 * 24 * 60 * 60,
      'NX'
    );
    if (!claimed) {
      return false;
    }

    let create;
    try {
      // Counted and written under the organisation's lock, so two invites
      // accepted at once cannot both take the last seat.
      create = await this._transaction.model.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${orgId} FOR UPDATE`;
        const active = await tx.userOrganization.count({
          where: { organizationId: orgId, disabled: false },
        });
        // Billing off: no seat limits anywhere, as when inviting.
        if (process.env.STRIPE_PUBLISHABLE_KEY && active >= seats) {
          return null;
        }
        return tx.userOrganization.create({
          data: {
            role,
            userId,
            organizationId: orgId,
          },
        });
      });
    } catch (err) {
      await ioRedis.del(`invite-used:${id}`);
      throw err;
    }
    if (!create) {
      await ioRedis.del(`invite-used:${id}`);
      // Told apart from a spent or invalid invite: the person can do
      // something about it (ask the owner), unlike an expired link.
      return 'no_seats' as const;
    }

    await this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        inviteId: id,
      },
    });

    return create;
  }

  async createOrgAndUser(
    body: Omit<CreateOrgUserDto, 'providerToken'> & { providerId?: string },
    hasEmail: boolean,
    ip: string,
    userAgent: string,
    language?: Language
  ) {
    return this._organization.model.organization.create({
      data: {
        name: workspaceName(body.company, body.email),
        ...storedApiKey(),
        allowTrial: true,
        isTrailing: true,
        region: organizationRegion(body.region),
        // Cleaned here as well: not every caller comes through the DTO.
        ...cleanSignupSource(body),
        users: {
          create: {
            role: Role.SUPERADMIN,
            user: {
              create: {
                activated: body.provider !== 'LOCAL' || !hasEmail,
                email: body.email,
                emailNormalized: normalizeEmail(body.email),
                password: body.password
                  ? AuthService.hashPassword(body.password)
                  : '',
                providerName: body.provider,
                providerId: body.providerId || '',
                timezone: 0,
                // The language of the sign-up page; their mails keep it.
                language: language || null,
                ip,
                agent: userAgent,
                // /auth/register validated the ToS checkbox (CreateOrgUserDto
                // @Equals(true)) before this runs — both LOCAL and OAuth paths.
                termsAcceptedAt: new Date(),
                // An account made with Google or Apple has that way in from
                // the start, where sign-in looks first (UserIdentity).
                ...(body.providerId &&
                (body.provider === 'GOOGLE' || body.provider === 'APPLE')
                  ? {
                      identities: {
                        create: {
                          provider: body.provider,
                          sub: body.providerId,
                          email: body.email,
                        },
                      },
                    }
                  : {}),
              },
            },
          },
        },
      },
      select: {
        id: true,
        users: {
          select: {
            user: true,
          },
        },
      },
    });
  }

  getOrgByCustomerId(customerId: string) {
    return this._organization.model.organization.findFirst({
      where: {
        paymentId: customerId,
      },
    });
  }

  async setStreak(organizationId: string, type: 'start' | 'end') {
    try {
      await this._organization.model.organization.update({
        where: {
          id: organizationId,
          ...(type === 'start'
            ? {
                streakSince: null,
              }
            : {}),
        },
        data: {
          ...(type === 'end' ? { streakSince: null } : {}),
          ...(type === 'start' ? { streakSince: new Date() } : {}),
        },
      });
    } catch (err) {}
  }

  // The newest published post, never in the future: the streak workflow sleeps
  // until a day after it. Deleted posts do not keep a streak alive.
  async getLastPublishDate(organizationId: string) {
    const now = Date.now();
    const until = new Date(now + STREAK_LOOKAHEAD_MS);
    const [org, recurring] = await Promise.all([
      this._organization.model.organization.findUnique({
        where: { id: organizationId },
        select: {
          post: {
            where: {
              deletedAt: null,
              parentPostId: null,
              intervalInDays: null,
              OR: [
                { state: 'PUBLISHED' },
                { state: 'QUEUE', publishDate: { lte: until } },
              ],
            },
            orderBy: { publishDate: 'desc' },
            take: 1,
            select: { publishDate: true },
          },
        },
      }),
      this._organization.model.organization.findUnique({
        where: { id: organizationId },
        select: {
          post: {
            where: {
              deletedAt: null,
              parentPostId: null,
              intervalInDays: { not: null },
              state: { in: ['PUBLISHED', 'QUEUE'] },
              publishDate: { lte: until },
            },
            select: { publishDate: true, intervalInDays: true },
          },
        },
      }),
    ]);
    return lastStreakPostAt(
      (org?.post || []).map((p) => p.publishDate),
      (recurring?.post || []) as Array<{ publishDate: Date; intervalInDays: number }>,
      now
    );
  }

  async getTeam(orgId: string) {
    return this._organization.model.organization.findUnique({
      where: {
        id: orgId,
      },
      select: {
        users: {
          select: {
            role: true,
            // The seat counter and the role controls read it: a seat turned
            // off by a downgrade is not used and cannot take ownership.
            disabled: true,
            user: {
              select: {
                email: true,
                id: true,
                sendSuccessEmails: true,
                sendFailureEmails: true,
              },
            },
          },
        },
      },
    });
  }

  // Who gets the organisation's mail. A seat disabled by a downgrade, or a
  // suspended account, kept receiving it, failure mails with post content
  // included.
  getAllUsersOrgs(orgId: string) {
    return this._organization.model.organization.findUnique({
      where: {
        id: orgId,
      },
      select: {
        users: {
          where: { disabled: false, user: { suspendedAt: null } },
          select: {
            user: {
              select: {
                email: true,
                id: true,
                sendSuccessEmails: true,
                sendFailureEmails: true,
              },
            },
          },
        },
      },
    });
  }

  // Who can see the API key today, to be told it was replaced: owners and
  // admins with a working seat and an account that is not suspended.
  async getApiKeyHolders(orgId: string) {
    // A member may be deleting their account meanwhile (readInOneSnapshot).
    const rows = await readInOneSnapshot(this._transaction.model, (tx) =>
      tx.userOrganization.findMany({
        where: {
          organizationId: orgId,
          role: { in: ROLES_THAT_SEE_THE_API_KEY },
          disabled: false,
          user: { suspendedAt: null },
        },
        select: { user: { select: { id: true, email: true } } },
      })
    );
    return rows.map((r) => r.user);
  }

  disableOrEnableNonSuperAdminUsers(orgId: string, disable: boolean) {
    return this.setSeats(orgId, undefined, disable);
  }

  // Turns seats off or on, never the owner's. An admin whose seat is turned
  // off can no longer use the organisation but kept the API key they had seen
  //: the key is replaced in the same transaction. Turning seats
  // back on replaces nothing. `userIds` undefined = every member but the owner.
  // Returns the admins whose seat was turned off.
  private setSeats(orgId: string, userIds: string[] | undefined, disabled: boolean) {
    const where = {
      organizationId: orgId,
      ...(userIds ? { userId: { in: userIds } } : {}),
      // Never disable the owner — the seat cap always keeps SUPERADMIN.
      role: { not: Role.SUPERADMIN },
    };
    return this._transaction.model.$transaction(async (tx) => {
      const admins = disabled
        ? await tx.userOrganization.findMany({
            where: { ...where, role: Role.ADMIN, disabled: false },
            select: { userId: true },
          })
        : [];
      const { count } = await tx.userOrganization.updateMany({
        where,
        data: { disabled },
      });
      if (admins.length) await replaceApiKeyIn(tx, orgId);
      return { count, adminsDisabled: admins.map((a) => a.userId) };
    });
  }

  // The user ids the toggle above affects — used to invalidate their cached
  // auth-context so a disable/enable takes effect immediately, not after the
  // cache TTL.
  async getNonSuperAdminMemberIds(orgId: string): Promise<string[]> {
    const rows = await this._userOrg.model.userOrganization.findMany({
      where: {
        organizationId: orgId,
        role: {
          not: Role.SUPERADMIN,
        },
      },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  // Role changes, the hand-over and removals read the current roles and write
  // under the organisation's lock, in one transaction. Checked
  // first and written later, "Make owner" and "make them a user" sent at once
  // both passed and the second demoted the new owner; two co-owners removing
  // each other both passed too: no owner left. The caller's role is read here
  // as well, not taken from the 30 s auth cache, so a former owner's open tab
  // cannot act as the owner.
  private lockedTeamChange<T>(
    orgId: string,
    actorId: string,
    targetId: string,
    change: (
      tx: Parameters<Parameters<PrismaTransaction['model']['$transaction']>[0]>[0],
      actor: { role: Role } | null,
      target: { role: Role; disabled: boolean; user: { suspendedAt: Date | null } } | null
    ) => Promise<T>
  ) {
    return this._transaction.model.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${orgId} FOR UPDATE`;
      const membership = (userId: string) =>
        tx.userOrganization.findUnique({
          where: { userId_organizationId: { userId, organizationId: orgId } },
          select: { role: true, disabled: true, user: { select: { suspendedAt: true } } },
        });
      return change(tx, await membership(actorId), await membership(targetId));
    });
  }

  changeMemberRole(
    orgId: string,
    actorId: string,
    targetId: string,
    role: 'USER' | 'ADMIN' | 'OWNER'
  ): Promise<
    | { ok: true; from: Role; keyReplaced: boolean }
    | { ok: false; reason: 'not-owner' | 'self' | 'not-member' | 'already-owner' | 'unavailable' }
  > {
    return this.lockedTeamChange(orgId, actorId, targetId, async (tx, actor, target) => {
      if (actor?.role !== Role.SUPERADMIN) return { ok: false, reason: 'not-owner' } as const;
      if (actorId === targetId) return { ok: false, reason: 'self' } as const;
      if (!target) return { ok: false, reason: 'not-member' } as const;
      const where = (userId: string) => ({
        userId_organizationId: { userId, organizationId: orgId },
      });
      if (role === 'OWNER') {
        if (target.role === Role.SUPERADMIN) return { ok: false, reason: 'already-owner' } as const;
        // A turned-off seat cannot use the organisation and a suspended
        // account cannot sign in: either would leave no owner who can act.
        if (target.disabled || target.user.suspendedAt) {
          return { ok: false, reason: 'unavailable' } as const;
        }
        await tx.userOrganization.update({ where: where(targetId), data: { role: Role.SUPERADMIN } });
        await tx.userOrganization.update({ where: where(actorId), data: { role: Role.ADMIN } });
      } else if (target.role !== role) {
        await tx.userOrganization.update({ where: where(targetId), data: { role } });
        if (role === 'USER' && ROLES_THAT_SEE_THE_API_KEY.includes(target.role)) {
          // A token of an app they approved acts as an admin of the
          // organisation (public.auth.middleware): it goes with the role.
          await tx.oAuthAuthorization.updateMany({
            where: { organizationId: orgId, userId: targetId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          await replaceApiKeyIn(tx, orgId);
          return { ok: true, from: target.role, keyReplaced: true } as const;
        }
      }
      return { ok: true, from: target.role, keyReplaced: false } as const;
    });
  }

  removeMember(
    orgId: string,
    actorId: string,
    targetId: string
  ): Promise<
    | { ok: true; keyReplaced: boolean }
    | { ok: false; reason: 'not-member' | 'forbidden' | 'last-owner' }
  > {
    const level = (role?: Role) =>
      role === Role.SUPERADMIN ? 2 : role === Role.ADMIN ? 1 : 0;
    return this.lockedTeamChange(orgId, actorId, targetId, async (tx, actor, target) => {
      if (!target) return { ok: false, reason: 'not-member' } as const;
      if (!actor || level(actor.role) < level(target.role)) {
        return { ok: false, reason: 'forbidden' } as const;
      }
      if (target.role === Role.SUPERADMIN) {
        const owners = await tx.userOrganization.count({
          where: { organizationId: orgId, role: Role.SUPERADMIN, disabled: false },
        });
        // The owner removing themselves (or the last other owner) left the
        // team with nobody who can manage members or billing.
        if (owners <= 1) return { ok: false, reason: 'last-owner' } as const;
      }
      // Apps they approved for this organisation leave with them.
      await tx.oAuthAuthorization.updateMany({
        where: { organizationId: orgId, userId: targetId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.userOrganization.delete({
        where: { userId_organizationId: { userId: targetId, organizationId: orgId } },
      });
      const keyReplaced = ROLES_THAT_SEE_THE_API_KEY.includes(target.role);
      if (keyReplaced) await replaceApiKeyIn(tx, orgId);
      return { ok: true, keyReplaced } as const;
    });
  }

  getActiveMemberCount(orgId: string) {
    return this._userOrg.model.userOrganization.count({
      where: { organizationId: orgId, disabled: false },
    });
  }

  getMembersForSeatReconcile(orgId: string) {
    return this._userOrg.model.userOrganization.findMany({
      where: { organizationId: orgId },
      select: { userId: true, role: true, disabled: true, createdAt: true },
    });
  }

  setMembersDisabled(orgId: string, userIds: string[], disabled: boolean) {
    return this.setSeats(orgId, userIds, disabled);
  }

  getShortlinkPreference(orgId: string) {
    return this._organization.model.organization.findUnique({
      where: {
        id: orgId,
      },
      select: {
        shortlink: true,
      },
    });
  }

  updateShortlinkPreference(orgId: string, shortlink: ShortLinkPreference) {
    return this._organization.model.organization.update({
      where: {
        id: orgId,
      },
      data: {
        shortlink,
      },
    });
  }
}
