import type { Language } from '@gitroom/helpers/market/market';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { Provider } from '@prisma/client';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { UserDetailDto } from '@gitroom/nestjs-libraries/dtos/users/user.details.dto';
import { EmailNotificationsDto } from '@gitroom/nestjs-libraries/dtos/users/email-notifications.dto';
import { TimezoneDto } from '@gitroom/nestjs-libraries/dtos/users/timezone.dto';

export const sameAddress = (stored?: string | null, typed?: string | null) =>
  !!stored && !!typed && stored.toLowerCase() === typed.toLowerCase();

@Injectable()
export class UsersRepository {
  constructor(
    private _user: PrismaRepository<'user'>,
    private _media: PrismaRepository<'media'>,
    private _identity: PrismaRepository<'userIdentity'>
  ) {}

  /**
   * Mark a user as seen. Fire-and-forget and already throttled by the caller:
   * a failure here must never touch the request it rode in on.
   */
  touchLastOnline(id: string) {
    return this._user.model.user
      .update({
        where: { id },
        data: { lastOnline: new Date() },
      })
      .catch((): undefined => undefined);
  }

  getImpersonateUser(name: string) {
    return this._user.model.user.findMany({
      where: {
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
      select: {
        id: true,
        name: true,
        email: true,
      },
      take: 10,
    });
  }

  getUserById(id: string) {
    // findFirst with an object id (a filter such as { not: '' }) returns the
    // first user; ids are strings, nothing else is looked up.
    if (typeof id !== 'string' || !id) {
      return Promise.resolve(null);
    }
    return this._user.model.user.findFirst({
      where: {
        id,
      },
    });
  }

  async getUserByEmail(email: string) {
    const include = { picture: { select: { id: true, path: true } } };
    // Exact match first, so an address stored exactly as asked always wins.
    // The case-insensitive fallback covers accounts saved before registration
    // lower-cased emails: the DTOs now lower-case what people type, which on
    // its own would lock those accounts out.
    const exact = await this._user.model.user.findFirst({
      where: { email, providerName: Provider.LOCAL },
      include,
    });
    if (exact) {
      return exact;
    }
    const anyCase = await this._user.model.user.findFirst({
      where: {
        email: { equals: email, mode: 'insensitive' },
        providerName: Provider.LOCAL,
      },
      include,
    });
    // The database compares case-insensitively with a pattern match, where
    // "_" and "%" in what was typed stand for any character: "v_ctim@x.com"
    // found victim@x.com under another name, past the lockout that counts
    // failures per typed address, and "%@gmail.com" sent a reset mail to
    // whoever came first. Only the same address in another case counts.
    return sameAddress(anyCase?.email, email) ? anyCase : null;
  }

  getUserByNormalizedEmail(normalizedEmail: string) {
    return this._user.model.user.findFirst({
      where: {
        emailNormalized: normalizedEmail,
        providerName: Provider.LOCAL,
      },
    });
  }

  activateUser(id: string) {
    return this._user.model.user.update({
      where: {
        id,
      },
      data: {
        activated: true,
      },
    });
  }

  // The way in of another account at this address (a password, Google or
  // Apple), so a sign-in from the app does not make a second account for a
  // person who already has one. Same address in any case only.
  async getOtherAccountProvider(email: string, except: Provider) {
    const found = await this._user.model.user.findFirst({
      where: {
        email: { equals: email, mode: 'insensitive' },
        NOT: { providerName: except },
      },
      select: { email: true, providerName: true },
    });
    return found && sameAddress(found.email, email) ? found.providerName : null;
  }

  setAppleRefreshToken(id: string, encrypted: string | null) {
    return this._user.model.user.update({
      where: { id },
      data: { appleRefreshToken: encrypted },
    });
  }

  // The account this Google or Apple person signs in to: a way in connected
  // to it (UserIdentity) first, then an account made with that provider
  // before the table existed. Only a non-empty string id is looked up: an
  // empty one matched every account the provider made without an id.
  async getUserByProvider(providerId: string, provider: Provider) {
    if (typeof providerId !== 'string' || !providerId) {
      return null;
    }
    const identity = await this._identity.model.userIdentity.findUnique({
      where: { provider_sub: { provider, sub: providerId } },
      include: { user: true },
    });
    if (identity) {
      return identity.user;
    }
    return this._user.model.user.findFirst({
      where: {
        providerId,
        providerName: provider,
      },
    });
  }

  // Connect a Google or Apple way in to an existing account.
  linkIdentity(userId: string, provider: Provider, sub: string, email: string) {
    return this._identity.model.userIdentity.create({
      data: { userId, provider, sub, email },
    });
  }

  // The Google and Apple ways in of an account, for Settings. The provider's
  // id (`sub`) stays on the server.
  listIdentities(userId: string) {
    return this._identity.model.userIdentity.findMany({
      where: { userId },
      select: { id: true, provider: true, email: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * The account a password signs in to. An account made with a password at
   * the address wins, as before; without one, an account made with Google or
   * Apple whose owner set a password from Settings (the link to set it went
   * to the address). The oldest one, if there are several. Addresses saved
   * before sign-up lower-cased them match in any case, as in getUserByEmail.
   */
  async getUserWithPasswordAtAddress(email: string) {
    const local = await this.getUserByEmail(email);
    if (local) {
      return local;
    }
    const candidates = await this._user.model.user.findMany({
      where: {
        email: { equals: email, mode: 'insensitive' },
        providerName: { not: Provider.LOCAL },
        password: { not: null },
      },
      include: { picture: { select: { id: true, path: true } } },
      orderBy: { createdAt: 'asc' },
      take: 5,
    });
    return candidates.find((u) => sameAddress(u.email, email)) ?? null;
  }

  /**
   * Whether an account made with a password, other than this one, has the
   * address: a password set on this account would then never open it (a
   * password signs in to that account first).
   */
  async passwordAccountElsewhere(userId: string, email: string) {
    const local = await this.getUserByEmail(email);
    return !!local && local.id !== userId;
  }

  /**
   * An account made with a password nobody confirmed goes to the person who
   * proved the address through Google or Apple: the password whoever made it
   * chose stops working, every session of it ends, and the address counts as
   * confirmed. Otherwise a stranger who registered the address first would
   * keep a way in after the owner signed in (pre-account takeover).
   */
  takeOverUnconfirmed(userId: string) {
    return this._user.model.user.update({
      where: { id: userId },
      data: {
        password: null,
        activated: true,
        tokenVersion: { increment: 1 },
      },
    });
  }

  /**
   * Writes only if the session version is still the one the reset link was
   * minted for. Two requests with the same link both passed the check before
   * either wrote, and the later password won. Returns how many rows
   * changed: 0 means the link was already used.
   *
   * For the account the link names, however it was made: an account made with
   * Google or Apple gets its first password this way (Settings, "Set a
   * password"). Who may be sent such a link is decided where it is minted.
   */
  async updatePassword(id: string, password: string, tokenVersion: number) {
    const { count } = await this._user.model.user.updateMany({
      where: {
        id,
        tokenVersion,
      },
      data: {
        password: AuthService.hashPassword(password),
        // Revoke every session issued before this reset (ASVS 3.3.1). The
        // caller must also bust the authctx cache so the bump is seen within
        // the 30s cache TTL.
        tokenVersion: { increment: 1 },
      },
    });
    return count;
  }

  /**
   * Activation by someone who did not type the account's password: active
   * and without that password in one write, or neither. Null when the
   * account was already active (the link was opened twice at once), so only
   * one of them hands out the link to choose a password.
   */
  async activateWithoutPassword(id: string, unusable: string) {
    const { count } = await this._user.model.user.updateMany({
      where: { id, activated: false },
      data: {
        activated: true,
        password: AuthService.hashPassword(unusable),
        tokenVersion: { increment: 1 },
      },
    });
    if (!count) {
      return null;
    }
    const user = await this._user.model.user.findUnique({
      where: { id },
      select: { tokenVersion: true },
    });
    return user?.tokenVersion ?? null;
  }

  // Activation by someone who typed the sign-up password: only while the
  // account is still inactive and the password is the one that was checked,
  // so a reset through the same link at the same moment wins.
  async activateWithCheckedPassword(id: string, passwordHash: string) {
    const { count } = await this._user.model.user.updateMany({
      where: { id, activated: false, password: passwordHash },
      data: { activated: true },
    });
    return count > 0;
  }

  changeAudienceSize(userId: string, audience: number) {
    return this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        audience,
      },
    });
  }

  async getPersonal(userId: string) {
    const user = await this._user.model.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        id: true,
        name: true,
        bio: true,
        picture: {
          select: {
            id: true,
            path: true,
          },
        },
      },
    });

    return user;
  }

  async changePersonal(userId: string, orgId: string, body: UserDetailDto) {
    // Media is connected by id only, so without this check a user could point
    // their avatar at another org's media row (IDOR). Confirm ownership first.
    if (body.picture?.id) {
      const owned = await this._media.model.media.findFirst({
        where: { id: body.picture.id, organizationId: orgId },
        select: { id: true },
      });
      if (!owned) {
        throw new ForbiddenException('Picture not found');
      }
    }

    await this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        name: body.fullname,
        bio: body.bio,
        picture: body.picture
          ? {
              connect: {
                id: body.picture.id,
              },
            }
          : {
              disconnect: true,
            },
      },
    });
  }

  async getEmailNotifications(userId: string) {
    return this._user.model.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        sendSuccessEmails: true,
        sendFailureEmails: true,
      },
    });
  }

  async updateEmailNotifications(userId: string, body: EmailNotificationsDto) {
    await this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        sendSuccessEmails: body.sendSuccessEmails,
        sendFailureEmails: body.sendFailureEmails,
      },
    });
  }

  async updateTimezone(userId: string, body: TimezoneDto) {
    await this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        timezoneName: body.timezoneName || null,
      },
      select: {
        id: true,
      },
    });
  }

  async updateLanguage(userId: string, language: Language) {
    await this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        language,
      },
      select: {
        id: true,
      },
    });
  }
}
