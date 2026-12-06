import { withLiveSubscription } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/live.subscription';
import { Injectable } from '@nestjs/common';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

/**
 * How many tokens one grant (app, person, organisation) keeps. A new sign-in
 * past this ends the oldest one, as GitHub does for OAuth apps (ten tokens per
 * user, app and scope).
 */
export const MAX_TOKENS_PER_AUTHORIZATION = 10;

@Injectable()
export class OAuthRepository {
  constructor(
    private _oauthApp: PrismaRepository<'oAuthApp'>,
    private _oauthAuth: PrismaRepository<'oAuthAuthorization'>,
    private _media: PrismaRepository<'media'>,
    private _transaction: PrismaTransaction
  ) {}

  async ownsMedia(orgId: string, mediaId: string) {
    return !!(await this._media.model.media.findFirst({
      where: { id: mediaId, organizationId: orgId, deletedAt: null },
      select: { id: true },
    }));
  }

  getAppByOrgId(orgId: string) {
    return this._oauthApp.model.oAuthApp.findFirst({
      where: {
        organizationId: orgId,
        // A connector that registered itself is nobody's own app.
        dynamic: false,
        deletedAt: null,
      },
      include: {
        picture: { select: { id: true, path: true } },
      },
    });
  }

  getAppByClientId(clientId: string) {
    return this._oauthApp.model.oAuthApp.findFirst({
      where: {
        clientId,
        deletedAt: null,
      },
      include: {
        picture: { select: { id: true, path: true } },
      },
    });
  }

  createApp(
    orgId: string,
    data: {
      name: string;
      description?: string;
      pictureId?: string;
      redirectUrl: string;
      clientId: string;
      clientSecret: string;
    }
  ) {
    return this._oauthApp.model.oAuthApp.create({
      data: {
        organizationId: orgId,
        name: data.name,
        description: data.description,
        pictureId: data.pictureId,
        redirectUrl: data.redirectUrl,
        clientId: data.clientId,
        clientSecret: data.clientSecret,
      },
      include: {
        picture: { select: { id: true, path: true } },
      },
    });
  }

  async updateApp(
    orgId: string,
    data: {
      name?: string;
      description?: string;
      pictureId?: string;
      redirectUrl?: string;
    }
  ) {
    const app = await this._oauthApp.model.oAuthApp.findFirst({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
    });
    if (!app) {
      return null;
    }
    return this._oauthApp.model.oAuthApp.update({
      where: { id: app.id },
      data,
      include: {
        picture: { select: { id: true, path: true } },
      },
    });
  }

  async deleteApp(orgId: string) {
    const app = await this._oauthApp.model.oAuthApp.findFirst({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
    });
    if (!app) {
      return null;
    }
    return this._oauthApp.model.oAuthApp.update({
      where: { id: app.id },
      data: {
        deletedAt: new Date(),
      },
    });
  }

  async updateClientSecret(orgId: string, newSecret: string) {
    const app = await this._oauthApp.model.oAuthApp.findFirst({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
    });
    if (!app) {
      return null;
    }
    return this._oauthApp.model.oAuthApp.update({
      where: { id: app.id },
      data: {
        clientSecret: newSecret,
      },
    });
  }

  createDynamicApp(data: {
    name: string;
    redirectUris: string[];
    clientId: string;
    clientSecret: string | null;
    tokenEndpointAuthMethod: string;
  }) {
    return this._oauthApp.model.oAuthApp.create({
      data: {
        organizationId: null,
        name: data.name,
        redirectUrl: data.redirectUris[0],
        redirectUris: data.redirectUris,
        clientId: data.clientId,
        clientSecret: data.clientSecret,
        dynamic: true,
        tokenEndpointAuthMethod: data.tokenEndpointAuthMethod,
      },
    });
  }

  /**
   * Starts a sign-in: the grant gets a fresh code. Tokens the grant already
   * has keep working, so a second connection (ChatGPT and Codex, two
   * computers) no longer signs the first one out. A grant that was revoked
   * starts again without its old tokens: they must not come back with it.
   */
  createAuthorization(data: {
    oauthAppId: string;
    userId: string;
    organizationId: string;
    authorizationCode: string;
    codeExpiresAt: Date;
    codeChallenge: string | null;
    redirectUri: string | null;
  }) {
    const key = {
      oauthAppId: data.oauthAppId,
      userId: data.userId,
      organizationId: data.organizationId,
    };
    return this._transaction.model.$transaction(async (tx) => {
      // The row is locked until this transaction ends: a revoke running at
      // the same moment either lands first (and its tokens are deleted here)
      // or waits and revokes the grant again. A plain read let a revoke slip
      // in between it and the upsert, which then brought the revoked tokens
      // back to life.
      const [existing] = await tx.$queryRaw<
        { id: string; revokedAt: Date | null }[]
      >`SELECT "id", "revokedAt" FROM "OAuthAuthorization"
        WHERE "oauthAppId" = ${key.oauthAppId}
          AND "userId" = ${key.userId}
          AND "organizationId" = ${key.organizationId}
        FOR UPDATE`;
      if (existing?.revokedAt) {
        await tx.oAuthAccessToken.deleteMany({
          where: { authorizationId: existing.id },
        });
      }
      return tx.oAuthAuthorization.upsert({
        where: { oauthAppId_userId_organizationId: key },
        create: {
          ...key,
          authorizationCode: data.authorizationCode,
          codeExpiresAt: data.codeExpiresAt,
          codeChallenge: data.codeChallenge,
          redirectUri: data.redirectUri,
        },
        update: {
          authorizationCode: data.authorizationCode,
          codeExpiresAt: data.codeExpiresAt,
          codeChallenge: data.codeChallenge,
          redirectUri: data.redirectUri,
          // The token from before the switch to OAuthAccessToken, if any.
          ...(existing?.revokedAt ? { accessToken: null } : {}),
          revokedAt: null,
        },
      });
    });
  }

  // Every form the code may be stored in (OAuthService.storedForms).
  findByCode(storedCodes: string[]) {
    return this._oauthAuth.model.oAuthAuthorization.findFirst({
      where: {
        authorizationCode: { in: storedCodes },
        revokedAt: null,
      },
    });
  }

  /**
   * Spends the code in the same write that issues the token. Two exchanges of
   * one code both read it before either wrote, both answered with a token,
   * and the first one stopped working. Returns 0 when it was spent. Every
   * stored form of the code counts: the backend's secrets upgrade may turn
   * the legacy one into its hash between the read and this write.
   *
   * The token is a row of its own; past MAX_TOKENS_PER_AUTHORIZATION the
   * oldest ones of this grant end.
   */
  async exchangeCodeForToken(
    id: string,
    storedCodes: string[],
    storedToken: string
  ) {
    return this._transaction.model.$transaction(async (tx) => {
      const { count } = await tx.oAuthAuthorization.updateMany({
        where: {
          id,
          authorizationCode: { in: storedCodes },
          revokedAt: null,
          codeExpiresAt: { gt: new Date() },
        },
        data: {
          authorizationCode: null,
          codeExpiresAt: null,
        },
      });
      if (!count) {
        return 0;
      }
      // The old column, while it is still read, keeps the newest token: an
      // instance on the previous release, running beside this one during the
      // rollout, knows only that column. What it holds now goes into the table
      // first, so a token that such an instance issued is not lost when the
      // column moves on.
      const grant = await tx.oAuthAuthorization.findUnique({
        where: { id },
        select: { accessToken: true },
      });
      if (grant?.accessToken) {
        await tx.oAuthAccessToken.createMany({
          data: [{ authorizationId: id, accessToken: grant.accessToken }],
          skipDuplicates: true,
        });
      }
      await tx.oAuthAccessToken.create({
        data: { authorizationId: id, accessToken: storedToken },
      });
      await tx.oAuthAuthorization.update({
        where: { id },
        data: { accessToken: storedToken },
      });
      const older = await tx.oAuthAccessToken.findMany({
        where: { authorizationId: id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: MAX_TOKENS_PER_AUTHORIZATION,
        select: { id: true },
      });
      if (older.length) {
        await tx.oAuthAccessToken.deleteMany({
          where: { id: { in: older.map((token) => token.id) } },
        });
      }
      return count;
    });
  }

  async findByAccessToken(storedTokens: string[]) {
    const authorization = await this._oauthAuth.model.oAuthAuthorization.findFirst({
      where: {
        revokedAt: null,
        OR: [
          { tokens: { some: { accessToken: { in: storedTokens } } } },
          // Issued before the switch to OAuthAccessToken (or by an instance
          // still on the previous release while this one starts).
          { accessToken: { in: storedTokens } },
        ],
      },
      include: {
        organization: {
          include: {
            subscription: {
              select: {
                subscriptionTier: true,
                totalChannels: true,
                isLifetime: true,
                // The credit cycle starts here; without it the public API and
                // MCP counted from the time of the request.
                createdAt: true,
                deletedAt: true,
              },
            },
          },
        },
        oauthApp: {
          select: { deletedAt: true },
        },
        user: {
          select: {
            id: true,
            suspendedAt: true,
            organizations: {
              where: { disabled: false, role: { in: ['ADMIN', 'SUPERADMIN'] } },
              select: { organizationId: true },
            },
          },
        },
      },
    });
    return (
      authorization && {
        ...authorization,
        organization: withLiveSubscription(authorization.organization),
      }
    );
  }

  getApprovedApps(userId: string) {
    return this._oauthAuth.model.oAuthAuthorization.findMany({
      where: {
        userId,
        revokedAt: null,
        OR: [{ tokens: { some: {} } }, { accessToken: { not: null } }],
      },
      // What the Approved Apps page shows, nothing more: the full rows carried
      // the app's client secret hash and this grant's access token hash.
      select: {
        id: true,
        createdAt: true,
        oauthApp: {
          select: {
            id: true,
            name: true,
            description: true,
            picture: { select: { path: true } },
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  // updateMany: an id that is not this user's matches nothing (count 0)
  // instead of throwing "record not found" as a 500.
  revokeAuthorization(userId: string, authId: string) {
    return this._oauthAuth.model.oAuthAuthorization.updateMany({
      where: {
        id: authId,
        userId,
      },
      data: {
        revokedAt: new Date(),
      },
    });
  }

  revokeAllForApp(oauthAppId: string) {
    return this._oauthAuth.model.oAuthAuthorization.updateMany({
      where: {
        oauthAppId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });
  }
}
