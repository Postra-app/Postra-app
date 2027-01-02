import type { Language } from '@gitroom/helpers/market/market';
import { Injectable } from '@nestjs/common';
import { UsersRepository } from '@gitroom/nestjs-libraries/database/prisma/users/users.repository';
import { Provider } from '@prisma/client';
import { UserDetailDto } from '@gitroom/nestjs-libraries/dtos/users/user.details.dto';
import { EmailNotificationsDto } from '@gitroom/nestjs-libraries/dtos/users/email-notifications.dto';
import { TimezoneDto } from '@gitroom/nestjs-libraries/dtos/users/timezone.dto';
import {
  OrganizationRepository,
  replaceApiKeyIn,
  ROLES_THAT_SEE_THE_API_KEY,
} from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.repository';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import {
  PrismaService,
  readInOneSnapshot,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { Logger, Optional } from '@nestjs/common';
import {
  ProviderGrant,
  ProviderGrantsService,
} from '@gitroom/nestjs-libraries/integrations/provider-grants.service';

// The account changed (password reset, suspension, sign-out everywhere)
// after the deletion was asked for: nothing was deleted.
export class AccountChangedError extends Error {
  constructor() {
    super('account changed since the deletion was requested');
  }
}

@Injectable()
export class UsersService {
  constructor(
    private _usersRepository: UsersRepository,
    private _organizationRepository: OrganizationRepository,
    private _prisma: PrismaService,
    @Optional() private _grants?: ProviderGrantsService,
    @Optional() private _organizationService?: OrganizationService
  ) {}

  touchLastOnline(id: string) {
    return this._usersRepository.touchLastOnline(id);
  }

  getUserByEmail(email: string) {
    return this._usersRepository.getUserByEmail(email);
  }

  getUserByNormalizedEmail(normalizedEmail: string) {
    return this._usersRepository.getUserByNormalizedEmail(normalizedEmail);
  }

  getUserById(id: string) {
    return this._usersRepository.getUserById(id);
  }

  getImpersonateUser(name: string) {
    return this._organizationRepository.getImpersonateUser(name);
  }

  getUserByProvider(providerId: string, provider: Provider) {
    return this._usersRepository.getUserByProvider(providerId, provider);
  }

  linkIdentity(userId: string, provider: Provider, sub: string, email: string) {
    return this._usersRepository.linkIdentity(userId, provider, sub, email);
  }

  takeOverUnconfirmed(userId: string) {
    return this._usersRepository.takeOverUnconfirmed(userId);
  }

  /**
   * Google or Apple proved the address of an account with a password:
   * connect the provider to it, and when nobody confirmed the account, hand
   * it to the owner of the address (the password whoever registered chose
   * removed, every session ended). One transaction under the account's row
   * lock: whether it was confirmed is read under the lock, so an activation
   * a moment earlier is not undone, and a failed connection leaves the
   * password where it was instead of an account with no way in.
   *
   * `connected` is false when the same provider account was connected
   * already (two sign-ins at once).
   */
  async connectToPasswordAccount(
    userId: string,
    provider: Provider,
    sub: string,
    email: string
  ): Promise<{ wasConfirmed: boolean; connected: boolean }> {
    return this._prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<
        { activated: boolean }[]
      >`SELECT "activated" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      if (!row) {
        throw new Error('Account not found');
      }
      const existing = await tx.userIdentity.findUnique({
        where: { provider_sub: { provider, sub } },
        select: { userId: true },
      });
      if (existing) {
        if (existing.userId !== userId) {
          throw new Error('Provider account connected to another account');
        }
        return { wasConfirmed: row.activated, connected: false };
      }
      if (!row.activated) {
        await tx.user.update({
          where: { id: userId },
          data: {
            password: null,
            activated: true,
            tokenVersion: { increment: 1 },
          },
        });
      }
      await tx.userIdentity.create({
        data: { userId, provider, sub, email },
      });
      return { wasConfirmed: row.activated, connected: true };
    });
  }

  listIdentities(userId: string) {
    return this._usersRepository.listIdentities(userId);
  }

  getUserWithPasswordAtAddress(email: string) {
    return this._usersRepository.getUserWithPasswordAtAddress(email);
  }

  passwordAccountElsewhere(userId: string, email: string) {
    return this._usersRepository.passwordAccountElsewhere(userId, email);
  }

  /**
   * Remove a Google or Apple way in from an account, unless it is the last
   * way in: an account with no password and no other provider could not be
   * signed in to again. The user row is locked, so two removals at once
   * cannot both see "one more is left" and take the last two.
   *
   * An account made with that provider also finds its owner through its own
   * providerId (the column from before UserIdentity), which is cleared too:
   * otherwise the provider would still sign in after it was removed.
   */
  async unlinkIdentity(
    userId: string,
    identityId: string
  ): Promise<'removed' | 'not_found' | 'last'> {
    return this._prisma.$transaction(async (tx) => {
      const [user] = await tx.$queryRaw<
        {
          email: string;
          password: string | null;
          providerName: Provider;
          providerId: string | null;
        }[]
      >`SELECT "email", "password", "providerName", "providerId" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      if (!user) {
        return 'not_found';
      }
      // A password is a way in only if it opens this account: with an
      // account made with a password at the same address, a password signs
      // in to that one instead.
      const passwordWorks =
        !!user.password &&
        (user.providerName === Provider.LOCAL ||
          !(await this._usersRepository.passwordAccountElsewhere(userId, user.email)));
      const identities = await tx.userIdentity.findMany({
        where: { userId },
        select: { id: true, provider: true, sub: true },
      });
      const target = identities.find((i) => i.id === identityId);
      if (!target) {
        return 'not_found';
      }
      if (!passwordWorks && identities.length <= 1) {
        return 'last';
      }
      await tx.userIdentity.delete({ where: { id: target.id } });
      if (
        user.providerName === target.provider &&
        user.providerId === target.sub
      ) {
        await tx.user.update({
          where: { id: userId },
          data: { providerId: null },
        });
      }
      return 'removed';
    });
  }

  getOtherAccountProvider(email: string, except: Provider) {
    return this._usersRepository.getOtherAccountProvider(email, except);
  }

  setAppleRefreshToken(id: string, encrypted: string | null) {
    return this._usersRepository.setAppleRefreshToken(id, encrypted);
  }

  activateUser(id: string) {
    return this._usersRepository.activateUser(id);
  }

  updatePassword(id: string, password: string, tokenVersion: number) {
    return this._usersRepository.updatePassword(id, password, tokenVersion);
  }

  activateWithCheckedPassword(id: string, passwordHash: string) {
    return this._usersRepository.activateWithCheckedPassword(id, passwordHash);
  }

  activateWithoutPassword(id: string, unusable: string) {
    return this._usersRepository.activateWithoutPassword(id, unusable);
  }

  getPersonal(userId: string) {
    return this._usersRepository.getPersonal(userId);
  }

  changePersonal(userId: string, orgId: string, body: UserDetailDto) {
    return this._usersRepository.changePersonal(userId, orgId, body);
  }

  getEmailNotifications(userId: string) {
    return this._usersRepository.getEmailNotifications(userId);
  }

  updateEmailNotifications(userId: string, body: EmailNotificationsDto) {
    return this._usersRepository.updateEmailNotifications(userId, body);
  }

  // Organizations that would be deleted together with this user (the user is
  // their only member). The delete endpoint cancels their Stripe subscriptions
  // before deleteAccount runs — the Subscription rows cascade away with the
  // org, so this is the last moment the customer can be looked up.
  async getSoleOwnedOrganizations(userId: string) {
    const memberships = await this._prisma.userOrganization.findMany({
      where: { userId },
      select: { organizationId: true },
    });

    const soleOrgIds: string[] = [];
    for (const { organizationId } of memberships) {
      const members = await this._prisma.userOrganization.count({
        where: activeMembers(organizationId, userId),
      });
      if (members <= 1) {
        soleOrgIds.push(organizationId);
      }
    }

    return soleOrgIds;
  }

  // GDPR / RODO right to erasure + Meta data-deletion requirement.
  // Hard-deletes the user and every organization the user solely owns. DB-level
  // ON DELETE CASCADE removes all org children (integrations + OAuth tokens,
  // posts, media, comments, ...). Organizations shared with other members are
  // kept; the user is simply detached (their UserOrganization row cascades away
  // when the user is deleted).
  // MobilePushToken cascades from both User and Organization (schema.prisma);
  // an older comment here said it did not.
  //
  // The database rows were only ever half of it. The files themselves stayed in
  // the bucket and stayed publicly readable through the CDN, because removeFile
  // is implemented three times over and was called from nowhere: after someone
  // exercised their right to erasure, every photo and video they had uploaded
  // was still a working URL. Postra is registered with the ICO, so that is an
  // obligation, not a tidy-up.
  // `expectedTokenVersion`: the session or link that asked for the deletion
  // was issued at this version. It is checked again under the user's row lock
  // inside the deleting transaction, so a password reset or a suspension that
  // lands while the deletion runs either happens first (nothing is deleted)
  // or waits for it.
  async deleteAccount(userId: string, expectedTokenVersion?: number) {
    const soleOrgIds = await this.getSoleOwnedOrganizations(userId);

    // Collected before the delete: the rows cascade away with the org, and
    // then there is nothing left to say which objects were theirs.
    const media = soleOrgIds.length
      ? await this._prisma.media.findMany({
          where: { organizationId: { in: soleOrgIds } },
          select: { path: true, thumbnail: true, organizationId: true },
        })
      : [];
    const otherFiles = new Map<string, string[]>();
    // The platform grants behind their channels, with the tokens
    // that can still revoke them.
    const grants = new Map<string, ProviderGrant[]>();
    for (const id of soleOrgIds) {
      otherFiles.set(id, await this.collectOtherStoredFiles(id));
      grants.set(id, (await this._grants?.collect([id])) ?? []);
    }

    const deletedOrgIds = new Set<string>();
    const keyReplacedIn: string[] = [];
    await this._prisma.$transaction(async (tx) => {
      if (expectedTokenVersion !== undefined) {
        const [row] = await tx.$queryRaw<{ tokenVersion: number }[]>`SELECT "tokenVersion" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
        if (!row || row.tokenVersion !== expectedTokenVersion) {
          throw new AccountChangedError();
        }
      }
      for (const id of soleOrgIds) {
        // Counted again under the organisation's row lock: someone accepting
        // an invitation between the first count and here had their new
        // membership, posts and channels deleted with the org. A
        // membership insert holds a key lock on this row, so the two wait
        // for each other.
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${id} FOR UPDATE`;
        const members = await tx.userOrganization.count({
          where: activeMembers(id, userId),
        });
        if (members > 1) continue;
        await tx.organization.delete({ where: { id } });
        deletedOrgIds.add(id);
      }

      // An organisation that stays needs an owner. The owner
      // leaving made nobody able to manage members or billing; the highest
      // role, then the longest-standing active member, takes over.
      const staying = await tx.userOrganization.findMany({
        where: { userId, role: 'SUPERADMIN' },
        select: { organizationId: true },
      });
      for (const { organizationId } of staying) {
        if (deletedOrgIds.has(organizationId)) continue;
        const otherOwners = await tx.userOrganization.count({
          where: {
            organizationId,
            role: 'SUPERADMIN',
            disabled: false,
            userId: { not: userId },
          },
        });
        if (otherOwners) continue;
        const heir = await tx.userOrganization.findFirst({
          where: { organizationId, disabled: false, userId: { not: userId } },
          orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
          select: { id: true },
        });
        if (heir) {
          await tx.userOrganization.update({
            where: { id: heir.id },
            data: { role: 'SUPERADMIN' },
          });
        }
      }

      // An admin or owner leaving a team that stays takes the API key they
      // could see: replaced before the membership goes.
      const sawTheKey = await tx.userOrganization.findMany({
        where: { userId, role: { in: ROLES_THAT_SEE_THE_API_KEY } },
        select: { organizationId: true },
      });
      for (const { organizationId } of sawTheKey) {
        if (deletedOrgIds.has(organizationId)) continue;
        await replaceApiKeyIn(tx, organizationId);
        keyReplacedIn.push(organizationId);
      }

      // The address is erased with the account: no audit row keeps it, whether
      // the row names them as the target of an admin action or only had the
      // address (a failed sign-in, rows written before ids were enough).
      const [leaving] = await tx.$queryRaw<{ email: string }[]>`SELECT "email" FROM "User" WHERE "id" = ${userId}`;
      if (leaving) {
        await tx.$executeRaw`UPDATE "AuditLog" SET "metadata" = "metadata" - 'email' WHERE jsonb_exists("metadata", 'email') AND ("metadata"->>'targetUserId' = ${userId} OR lower("metadata"->>'email') = lower(${leaving.email}))`;
      }

      await tx.user.delete({ where: { id: userId } });
    });
    if (keyReplacedIn.length) {
      await this._organizationService?.afterApiKeyReplaced(
        keyReplacedIn,
        'admin-left',
        userId
      );
    }

    await this.removeStoredFiles(
      media.filter((m) => deletedOrgIds.has(m.organizationId)),
      [...deletedOrgIds].flatMap((id) => otherFiles.get(id) ?? [])
    );
    await this._grants?.revokeUnused(
      [...deletedOrgIds].flatMap((id) => grants.get(id) ?? [])
    );

    // The organisations that really went: one that someone joined before the
    // count under its lock stayed, although it was a candidate.
    return { deleted: true, deletedOrgIds: [...deletedOrgIds] };
  }

  /**
   * Everything Postra holds about one person, as JSON — the answer to a
   * subject access request (UK GDPR art. 15) and a portable copy (art. 20).
   *
   * An organisation the person owns alone is theirs, so its channels, posts,
   * media and settings come with it. In an organisation shared with others
   * only the membership and their own comments are theirs to receive; the
   * rest belongs to the team. Secrets never leave: no password hash, no
   * channel or OAuth tokens, no session version.
   */
  async exportUserData(userId: string) {
    const user = await this._prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        lastName: true,
        bio: true,
        timezone: true,
        timezoneName: true,
        language: true,
        providerName: true,
        createdAt: true,
        activated: true,
        termsAcceptedAt: true,
        lastOnline: true,
        sendSuccessEmails: true,
        sendFailureEmails: true,
        suspendedAt: true,
        suspendedReason: true,
      },
    });
    if (!user) {
      return null;
    }

    // Another owner may delete one of these organisations meanwhile
    // (readInOneSnapshot).
    const memberships = await readInOneSnapshot(this._prisma, (tx) =>
      tx.userOrganization.findMany({
        where: { userId },
        select: {
          role: true,
          createdAt: true,
          organization: { select: { id: true, name: true, createdAt: true } },
        },
      })
    );
    const soleOrgIds = new Set(await this.getSoleOwnedOrganizations(userId));

    const organizations = [];
    for (const { role, createdAt, organization } of memberships) {
      const id = organization.id;
      const entry: Record<string, unknown> = {
        id,
        name: organization.name,
        role,
        memberSince: createdAt,
        ownedAlone: soleOrgIds.has(id),
      };
      if (soleOrgIds.has(id)) {
        const where = { organizationId: id };
        Object.assign(entry, {
          subscription: await this._prisma.subscription.findFirst({
            where,
            select: { subscriptionTier: true, period: true, totalChannels: true, createdAt: true, cancelAt: true },
          }),
          channels: await this._prisma.integration.findMany({
            where,
            select: { id: true, name: true, providerIdentifier: true, profile: true, disabled: true, createdAt: true, deletedAt: true },
          }),
          posts: await this._prisma.post.findMany({
            where,
            select: { id: true, group: true, integrationId: true, content: true, image: true, state: true, publishDate: true, releaseURL: true, createdAt: true, deletedAt: true },
            orderBy: { createdAt: 'asc' },
          }),
          media: await this._prisma.media.findMany({
            where,
            select: { id: true, name: true, path: true, type: true, alt: true, aiGenerated: true, createdAt: true, deletedAt: true },
          }),
          signatures: await this._prisma.signatures.findMany({ where, select: { content: true, autoAdd: true, createdAt: true } }),
          postReviews: await this._prisma.postReview.findMany({
            where,
            select: { postId: true, status: true, reviewerName: true, note: true, decidedAt: true, createdAt: true, expiresAt: true, revokedAt: true },
            orderBy: { createdAt: 'asc' },
          }),
          sets: await this._prisma.sets.findMany({ where, select: { name: true, content: true, createdAt: true } }),
          webhooks: await this._prisma.webhooks.findMany({ where, select: { name: true, url: true, createdAt: true, deletedAt: true } }),
          autoPosts: await this._prisma.autoPost.findMany({ where, select: { title: true, url: true, active: true, createdAt: true, deletedAt: true } }),
          brandKit: await this._prisma.brandKit.findFirst({
            where,
            select: {
              logoPath: true, primaryColor: true, secondaryColor: true, textColor: true, font: true, tone: true,
              styleNotes: true, styleSamples: true, styleFileName: true, styleFileText: true, style: true, styleUpdatedAt: true,
            },
          }),
          notifications: await this._prisma.notifications.findMany({ where, select: { content: true, link: true, createdAt: true } }),
          aiUsage: await this._prisma.aiUsage.findMany({
            where,
            select: { engine: true, model: true, unit: true, inputAmount: true, outputAmount: true, createdAt: true },
          }),
        });
      }
      organizations.push(entry);
    }

    return {
      format: 'postra-personal-data-v1',
      exportedAt: new Date().toISOString(),
      user,
      organizations,
      comments: await this._prisma.comments.findMany({
        where: { userId },
        select: { organizationId: true, postId: true, content: true, createdAt: true, deletedAt: true },
      }),
      approvedApps: await this._prisma.oAuthAuthorization.findMany({
        where: { userId },
        select: { organizationId: true, createdAt: true, revokedAt: true, oauthApp: { select: { name: true } } },
      }),
      mobileDevices: await this._prisma.mobilePushToken.findMany({
        where: { userId },
        select: { platform: true, createdAt: true },
      }),
      securityLog: await this._prisma.auditLog.findMany({
        where: { userId },
        select: { action: true, ip: true, userAgent: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    };
  }

  /**
   * Delete one organization and nothing else.
   *
   * Account deletion removes the organizations a user solely owns; this is the
   * other half an operator needs — a customer who wants one workspace gone, or
   * an organization created by mistake — without touching anybody's login.
   * Members simply lose the membership, which cascades with the organization.
   *
   * The media objects are collected before the delete for the same reason as
   * in deleteAccount: afterwards no row remembers which files were theirs, and
   * the bucket keeps serving them through the CDN.
   */
  async deleteOrganization(organizationId: string) {
    const media = await this._prisma.media.findMany({
      where: { organizationId },
      select: { path: true, thumbnail: true },
    });
    const otherFiles = await this.collectOtherStoredFiles(organizationId);
    const grants = (await this._grants?.collect([organizationId])) ?? [];

    await this._prisma.organization.delete({ where: { id: organizationId } });

    await this.removeStoredFiles(media, otherFiles);
    await this._grants?.revokeUnused(grants);

    return { mediaRemoved: media.length };
  }

  /**
   * Best-effort removal of the objects behind deleted media rows.
   *
   * Deliberately after the transaction and never inside it: the database delete
   * is the erasure that must not be rolled back by a storage hiccup. A file the
   * bucket no longer has is not an error — the same object can be referenced by
   * a row and its thumbnail.
   */
  /**
   * The organisation's files that have no media row: channel avatars (the
   * profile picture is copied into our bucket when a channel connects), the
   * brand kit logo, and post pictures that never went through the library
   * (Auto Post, the agent). Only files in our own storage: an avatar or a
   * post picture can just as well be Facebook's or an RSS feed's URL, and
   * removeFile would read its path as a key in our bucket.
   */
  private async collectOtherStoredFiles(organizationId: string) {
    const base = storedFilesBase();
    if (!base) {
      return [];
    }

    const where = { organizationId };
    const [integrations, brandKits, posts] = await Promise.all([
      this._prisma.integration.findMany({ where, select: { picture: true } }),
      this._prisma.brandKit.findMany({ where, select: { logoPath: true } }),
      this._prisma.post.findMany({
        where: { ...where, image: { not: null } },
        select: { image: true },
      }),
    ]);

    const ours = new RegExp(`${escapeRegExp(base)}/[^"'\\s?#]+`, 'g');
    return [
      ...new Set(
        [
          ...integrations.map((i) => i.picture),
          ...brandKits.map((b) => b.logoPath),
          ...posts.map((p) => p.image),
        ].flatMap((text): string[] => (text ? text.match(ours) ?? [] : []))
      ),
    ];
  }

  /** Whether any row left after the delete still points at this file. */
  private async isStillUsed(path: string) {
    const counts = await Promise.all([
      this._prisma.media.count({
        where: { OR: [{ path }, { thumbnail: path }] },
      }),
      this._prisma.integration.count({ where: { picture: path } }),
      this._prisma.brandKit.count({ where: { logoPath: path } }),
      this._prisma.post.count({ where: { image: { contains: path } } }),
    ]);
    return counts.some(Boolean);
  }

  private async removeStoredFiles(
    media: { path: string; thumbnail: string | null }[],
    otherFiles: string[] = []
  ) {
    // Every file is checked against what is left after the delete, the
    // media rows' own included: a thumbnail is any URL the client set
    // (POST /media/information), so it can name a file another organisation
    // still uses, and deleting this account removed that file from the
    // bucket. A file somebody else still shows is left alone.
    const candidates = new Set([
      ...(media.flatMap((m) => [m.path, m.thumbnail]).filter(Boolean) as string[]),
      ...otherFiles,
    ]);
    const paths: string[] = [];
    for (const path of candidates) {
      if (!(await this.isStillUsed(path))) {
        paths.push(path);
      }
    }

    if (!paths.length) {
      return;
    }

    const storage = UploadFactory.createStorage();
    let failed = 0;
    for (const path of paths) {
      try {
        await storage.removeFile(path);
      } catch {
        failed++;
      }
    }

    if (failed) {
      Logger.warn(
        `deleteAccount: ${failed}/${paths.length} stored file(s) could not be removed`
      );
    }
  }

  updateTimezone(userId: string, body: TimezoneDto) {
    return this._usersRepository.updateTimezone(userId, body);
  }

  updateLanguage(userId: string, language: Language) {
    return this._usersRepository.updateLanguage(userId, language);
  }
}

// The public address our storage serves uploads from, which every stored
// file's URL starts with. Local storage keeps media rows only.
const storedFilesBase = () => {
  const base =
    process.env.STORAGE_PROVIDER === 's3'
      ? process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY
      : process.env.STORAGE_PROVIDER === 'cloudflare'
      ? process.env.CLOUDFLARE_BUCKET_URL
      : undefined;
  return base?.replace(/\/+$/, '') || undefined;
};

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Members who count for keeping an organisation: the person leaving, and
// everyone else who is not switched off (upstream d6f881a89). One left with
// only switched-off members goes with the account.
const activeMembers = (organizationId: string, userId: string) => ({
  organizationId,
  OR: [{ userId }, { disabled: false }],
});
