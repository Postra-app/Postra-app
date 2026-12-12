import { Injectable, Logger } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import type { StoredObject } from '@gitroom/nestjs-libraries/upload/upload.interface';
import { posterFor } from '@gitroom/nestjs-libraries/videos/poster/video.poster';
import dayjs from 'dayjs';
import { isOwnMediaUrl } from '@gitroom/helpers/utils/own.media.url';

/**
 * Housekeeping that nothing else does.
 *
 * Two jobs that turned out to be the same job. Three tables grow without a
 * ceiling — a grep for a purge, a cron or a retention window across the whole
 * repository returns nothing — and the storage bucket keeps every object whose
 * media row was soft-deleted, which is every file a customer has ever removed
 * from their library.
 *
 * Deleting media is soft on purpose: a scheduled post can still be holding the
 * file, so `removeFile` at the point of deletion is the wrong answer and that
 * is why adding one was not the fix. What it needs is a sweeper
 * that checks whether anything still refers to the object, which is what this
 * does, and which only makes sense as a periodic job.
 *
 * Everything here is dry-run unless told otherwise, and the report says what
 * it would touch.
 */

export interface RetentionWindows {
  errorsDays: number;
  auditDays: number;
  aiUsageDays: number;
  /** Handled Stripe webhook events (StripeProcessedEvent). */
  stripeEventsDays: number;
  /** How long a soft-deleted media row waits before its object is swept. */
  mediaGraceDays: number;
  /** A phone's push token not refreshed for this long belongs to an ended session. */
  pushTokenDays: number;
  /** One customer use of a feature and its outcome (FeatureEvent). */
  featureEventsDays: number;
}

export const DEFAULT_RETENTION: RetentionWindows = {
  // The privacy policy promises technical logs for up to 90 days, and the
  // panel's widest named filter is 90 days too.
  errorsDays: 90,
  // Accountability records outlive diagnostics: who granted what, to whom,
  // from which address. Kept over a year so a dispute a year old can be
  // answered, and within the policy's "up to 13 months": 400 days outlived
  // the shortest 13 months by days.
  auditDays: 390,
  aiUsageDays: 390,
  // The webhook's record of handled events only has to outlive redeliveries:
  // Stripe retries for 3 days and the CLI resends up to 30 days after the
  // event. Kept as long as technical logs; it grew without a limit.
  stripeEventsDays: 90,
  // A soft-deleted file is recoverable until this passes. Long enough that
  // "I deleted it by mistake" is answerable, short enough to bound the bucket.
  mediaGraceDays: 30,
  // The policy keeps a push token "until you sign out". The app refreshes its
  // token on every launch and a session ends 30 days after signing in,
  // so an older token is a phone that has signed out without
  // telling us: reinstalled, wiped or abandoned.
  pushTokenDays: 30,
  // Feature events are technical logs: the policy's 90 days.
  featureEventsDays: 90,
};

export interface PurgeReport {
  apply: boolean;
  windows: RetentionWindows;
  errors: number;
  auditLog: number;
  aiUsage: number;
  stripeEvents: number;
  pushTokens: number;
  featureEvents: number;
}

export interface SweepReport {
  apply: boolean;
  graceDays: number;
  candidates: number;
  /** Objects a live reference still points at, so they were left alone. */
  stillReferenced: number;
  removed: number;
  failed: number;
}

export interface UnlistedSweepReport {
  apply: boolean;
  graceDays: number;
  /** Stored objects under a dated key (the shape every upload gets). */
  listed: number;
  /** Of those, older than the grace window. */
  old: number;
  /** Old objects no row of any table mentions. */
  unreferenced: number;
  removed: number;
  /** The storage refused; tried again tomorrow, and the day is not "ok". */
  failed: number;
  bytes: number;
  /** Too many to be believable: nothing removed, the run is reported. */
  refused: boolean;
}

// The key every upload gets: <yyyy>/<mm>/<dd>/<file>.
const STORED_KEY = /^\d{4}\/\d{2}\/\d{2}\/[A-Za-z0-9._-]+$/;
// A sweep that would remove more than this share of the old objects (and more
// than the floor) is more likely a broken reference scan than real litter.
const UNLISTED_SWEEP_MAX_SHARE = 0.2;
const UNLISTED_SWEEP_FLOOR = 50;

@Injectable()
export class MaintenanceService {
  constructor(
    private _prisma: PrismaRepository<
      | 'errors'
      | 'auditLog'
      | 'aiUsage'
      | 'featureEvent'
      | 'media'
      | 'post'
      | 'brandKit'
      | 'integration'
      | 'user'
      | 'socialMediaAgency'
      | 'oAuthApp'
      | 'stripeProcessedEvent'
      | 'mobilePushToken'
      | '$queryRawUnsafe'
      | '$executeRawUnsafe'
    >
  ) {}

  /**
   * The agent's chat memory of organisations that no longer exist.
   *
   * Mastra keeps threads, messages and working memory in its own tables, keyed
   * by the organisation id with no foreign key, so nothing cascaded when an
   * account was deleted and its conversations stayed. Run daily,
   * this keeps the policy's "deleted within 30 days of account deletion" for
   * them too. Returns the threads removed (or that would be).
   */
  async purgeOrphanAgentMemory(apply: boolean): Promise<number> {
    const [{ ok }] = await this._prisma.model.$queryRawUnsafe<{ ok: boolean }[]>(
      `SELECT to_regclass('mastra_threads') IS NOT NULL
          AND to_regclass('mastra_messages') IS NOT NULL
          AND to_regclass('mastra_resources') IS NOT NULL AS ok`
    );
    if (!ok) {
      return 0;
    }
    const orphanThread = `NOT EXISTS (SELECT 1 FROM "Organization" o WHERE o.id = t."resourceId")`;
    if (!apply) {
      const [{ n }] = await this._prisma.model.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM mastra_threads t WHERE ${orphanThread}`
      );
      return n;
    }
    await this._prisma.model.$executeRawUnsafe(
      `DELETE FROM mastra_messages m
        WHERE m.thread_id IN (SELECT t.id FROM mastra_threads t WHERE ${orphanThread})`
    );
    const threads = await this._prisma.model.$executeRawUnsafe(
      `DELETE FROM mastra_threads t WHERE ${orphanThread}`
    );
    await this._prisma.model.$executeRawUnsafe(
      `DELETE FROM mastra_resources r
        WHERE NOT EXISTS (SELECT 1 FROM "Organization" o WHERE o.id = r.id)`
    );
    return threads;
  }

  /**
   * Drop rows older than their retention window.
   *
   * Errors cascade with their organization and their post, so the rows this
   * removes are old failures of organizations that still exist. AuditLog and
   * AiUsage have no foreign key at all — they are the genuine orphans, and
   * they are also the two that must not be trimmed aggressively.
   */
  async purgeOldRecords(
    apply: boolean,
    windows: RetentionWindows = DEFAULT_RETENTION
  ): Promise<PurgeReport> {
    const cutoff = (days: number) => dayjs().subtract(days, 'day').toDate();

    const errorsWhere = { createdAt: { lt: cutoff(windows.errorsDays) } };
    const auditWhere = { createdAt: { lt: cutoff(windows.auditDays) } };
    const aiUsageWhere = { createdAt: { lt: cutoff(windows.aiUsageDays) } };
    const stripeEventsWhere = {
      createdAt: { lt: cutoff(windows.stripeEventsDays) },
    };
    const pushTokensWhere = {
      updatedAt: { lt: cutoff(windows.pushTokenDays) },
    };
    const featureEventsWhere = {
      createdAt: { lt: cutoff(windows.featureEventsDays) },
    };

    if (!apply) {
      const [errors, auditLog, aiUsage, stripeEvents, pushTokens, featureEvents] =
        await Promise.all([
          this._prisma.model.errors.count({ where: errorsWhere }),
          this._prisma.model.auditLog.count({ where: auditWhere }),
          this._prisma.model.aiUsage.count({ where: aiUsageWhere }),
          this._prisma.model.stripeProcessedEvent.count({
            where: stripeEventsWhere,
          }),
          this._prisma.model.mobilePushToken.count({ where: pushTokensWhere }),
          this._prisma.model.featureEvent.count({ where: featureEventsWhere }),
        ]);
      return {
        apply,
        windows,
        errors,
        auditLog,
        aiUsage,
        stripeEvents,
        pushTokens,
        featureEvents,
      };
    }

    const [errors, auditLog, aiUsage, stripeEvents, pushTokens, featureEvents] =
      await Promise.all([
        this._prisma.model.errors.deleteMany({ where: errorsWhere }),
        this._prisma.model.auditLog.deleteMany({ where: auditWhere }),
        this._prisma.model.aiUsage.deleteMany({ where: aiUsageWhere }),
        this._prisma.model.stripeProcessedEvent.deleteMany({
          where: stripeEventsWhere,
        }),
        this._prisma.model.mobilePushToken.deleteMany({
          where: pushTokensWhere,
        }),
        this._prisma.model.featureEvent.deleteMany({
          where: featureEventsWhere,
        }),
      ]);

    return {
      apply,
      windows,
      errors: errors.count,
      auditLog: auditLog.count,
      aiUsage: aiUsage.count,
      stripeEvents: stripeEvents.count,
      pushTokens: pushTokens.count,
      featureEvents: featureEvents.count,
    };
  }

  /**
   * Remove stored objects behind media rows that nothing refers to any more.
   *
   * Conservative by construction: a candidate is skipped the moment any live
   * reference is found, and "I could not tell" counts as a reference. Deleting
   * an object that a scheduled post still needs is not recoverable, whereas
   * keeping one costs pennies.
   */
  async sweepOrphanMedia(
    apply: boolean,
    graceDays = DEFAULT_RETENTION.mediaGraceDays
  ): Promise<SweepReport> {
    const cutoff = dayjs().subtract(graceDays, 'day').toDate();

    const candidates = await this._prisma.model.media.findMany({
      where: { deletedAt: { not: null, lt: cutoff } },
      select: { id: true, path: true, thumbnail: true },
    });

    const report: SweepReport = {
      apply,
      graceDays,
      candidates: candidates.length,
      stillReferenced: 0,
      removed: 0,
      failed: 0,
    };

    if (!candidates.length) {
      return report;
    }

    const referenced = await this.collectLiveReferences();
    const storage = UploadFactory.createStorage();

    // A path can be shared between a media row and another row's thumbnail, so
    // work out the full set of objects to drop before touching the bucket.
    const keep = new Set<string>();
    const drop = new Map<string, string[]>();
    // Rows that name nothing in our storage: only the row goes.
    const nothingStored: string[] = [];

    for (const row of candidates) {
      // What is on someone else's host is not ours to delete, and what the
      // row says about it is not a reason to touch our own storage.
      const paths = ([row.path, row.thumbnail].filter(Boolean) as string[]).filter(
        (path) => !namesForeignHost(path)
      );
      const isReferenced =
        referenced.ids.has(row.id) ||
        paths.some((path) => referenced.paths.has(storedObjectOf(path)));

      if (isReferenced) {
        report.stillReferenced++;
        for (const path of paths) {
          keep.add(path);
        }
        continue;
      }

      for (const path of paths) {
        drop.set(path, [...(drop.get(path) ?? []), row.id]);
      }
      if (!paths.length) {
        nothingStored.push(row.id);
      }
    }

    for (const path of keep) {
      drop.delete(path);
    }

    // A second look right before deleting: the first scan can be minutes old
    // on a big library, and a post or Studio project saved meanwhile with one
    // of these URLs would have lost its picture. Nothing
    // reserves an object, so this narrows the window rather than closing it.
    if (apply && drop.size) {
      const now = await this.collectLiveReferences();
      for (const [path, ids] of [...drop]) {
        if (
          now.paths.has(storedObjectOf(path)) ||
          ids.some((id) => now.ids.has(id))
        ) {
          drop.delete(path);
          report.stillReferenced += ids.length;
        }
      }
    }

    const notRemoved = new Set<string>();
    for (const path of drop.keys()) {
      if (!apply) {
        report.removed++;
        continue;
      }
      try {
        await storage.removeFile(path);
        report.removed++;
      } catch {
        report.failed++;
        notRemoved.add(path);
      }
    }

    if (apply && nothingStored.length) {
      await this._prisma.model.media.deleteMany({
        where: { id: { in: nothingStored } },
      });
    }

    if (apply && report.removed) {
      // The rows go too: keeping a soft-deleted row whose object is gone would
      // make the next run reconsider the same files forever. A row whose file
      // could not be removed stays, so the next run tries again instead of
      // leaving the file behind with nothing pointing at it.
      const keptIds = new Set(
        [...notRemoved].flatMap((path) => drop.get(path) ?? [])
      );
      const sweptIds = [...new Set([...drop.values()].flat())].filter(
        (id) => !keptIds.has(id)
      );
      await this._prisma.model.media.deleteMany({
        where: { id: { in: sweptIds } },
      });
    }

    if (report.failed) {
      Logger.warn(
        `sweepOrphanMedia: ${report.failed} object(s) could not be removed`
      );
    }

    return report;
  }

  /**
   * Videos without a poster frame: the ones stored before posters
   * existed, and any whose frame the upload did not get to (a restart). The
   * newest first, a bounded number per day; a video ffmpeg cannot read is
   * marked so it is not tried again.
   */
  async fillVideoPosters(
    limit = 100,
    extract?: Parameters<typeof posterFor>[2],
    // Dry-run: only counts the videos that would get a frame.
    apply = true
  ): Promise<{ filled: number; none: number; failed: number; candidates: number }> {
    const rows = await this._prisma.model.media.findMany({
      where: {
        type: 'video',
        poster: null,
        deletedAt: null,
        // Leave the upload's own attempt its minute.
        createdAt: { lt: dayjs().subtract(10, 'minute').toDate() },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, path: true },
    });
    const storage = UploadFactory.createStorage();
    const report = { filled: 0, none: 0, failed: 0, candidates: rows.length };
    if (!apply) return report;
    for (const row of rows) {
      try {
        const poster = await posterFor(row.path, storage, extract);
        if (poster === null) continue;
        await this._prisma.model.media.updateMany({
          where: { id: row.id, poster: null },
          data: { poster },
        });
        if (poster) report.filled++;
        else report.none++;
      } catch (err) {
        report.failed++;
        Logger.warn(`fillVideoPosters: ${row.id}: ${(err as Error)?.message}`);
      }
    }
    return report;
  }

  /**
   * Stored files that no row refers to at all: a thumbnail uploaded without
   * a library row and then replaced, an upload whose save never happened, the
   * files of a test. sweepOrphanMedia only ever looks at media rows, so these
   * stayed in the bucket for good.
   *
   * Blunt on purpose, like the reference check above: every row of every
   * table is read as text and any dated key found in it (plain or
   * URL-encoded) is kept. A false positive keeps a file; a false negative
   * would delete one in use. Only objects older than the grace window, a
   * second look right before deleting, and a refusal when the share is too
   * large to be real.
   */
  async sweepUnlistedObjects(
    apply: boolean,
    graceDays = DEFAULT_RETENTION.mediaGraceDays
  ): Promise<UnlistedSweepReport> {
    const report: UnlistedSweepReport = {
      apply,
      graceDays,
      listed: 0,
      old: 0,
      unreferenced: 0,
      removed: 0,
      failed: 0,
      bytes: 0,
      refused: false,
    };
    const storage = UploadFactory.createStorage();
    if (!storage.listStored || !storage.removeStored) {
      return report;
    }
    const cutoff = dayjs().subtract(graceDays, 'day').toDate();
    const old: StoredObject[] = [];
    for await (const item of storage.listStored()) {
      if (!STORED_KEY.test(item.key)) continue;
      report.listed++;
      if (item.lastModified < cutoff) old.push(item);
    }
    report.old = old.length;
    if (!old.length) {
      return report;
    }

    const referenced = await this.referencedStoredKeys();
    let drop = old.filter((item) => !referenced.has(item.key));
    report.unreferenced = drop.length;
    if (
      drop.length > UNLISTED_SWEEP_FLOOR &&
      drop.length > old.length * UNLISTED_SWEEP_MAX_SHARE
    ) {
      report.refused = true;
      Logger.warn(
        `sweepUnlistedObjects: ${drop.length} of ${old.length} old objects look unreferenced; refusing to remove that many`
      );
      return report;
    }
    if (!apply || !drop.length) {
      return report;
    }

    const again = await this.referencedStoredKeys();
    drop = drop.filter((item) => !again.has(item.key));
    for (const item of drop) {
      try {
        await storage.removeStored(item);
        report.removed++;
        report.bytes += item.size;
      } catch {
        report.failed++;
      }
    }
    if (report.failed) {
      Logger.warn(
        `sweepUnlistedObjects: ${report.failed} object(s) could not be removed`
      );
    }
    return report;
  }

  // Every dated storage key any row mentions, in any table.
  private async referencedStoredKeys(): Promise<Set<string>> {
    const tables = await this._prisma.model.$queryRawUnsafe<{ t: string }[]>(
      `SELECT table_name AS t FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
         AND table_name NOT LIKE '\\_prisma%'`
    );
    const keys = new Set<string>();
    for (const { t } of tables) {
      if (!/^[A-Za-z0-9_]+$/.test(t)) continue;
      const rows = await this._prisma.model.$queryRawUnsafe<{ k: string }[]>(
        `SELECT DISTINCT (regexp_matches(x::text, '(\\d{4}(?:/|%2[Ff])\\d{2}(?:/|%2[Ff])\\d{2}(?:/|%2[Ff])[A-Za-z0-9._-]+)', 'g'))[1] AS k FROM "${t}" x`
      );
      for (const { k } of rows) {
        keys.add(k.replace(/%2[Ff]/g, '/'));
      }
    }
    return keys;
  }

  /**
   * Everything that could still be pointing at a stored object.
   *
   * By media id: a user's avatar, an agency logo, a brand kit logo, an OAuth
   * app picture — all declared `onDelete: SetNull`, which only fires on a hard
   * delete, so a soft-deleted row can still be somebody's profile picture.
   *
   * By path: a post's image list (client-controlled JSON holding ids, paths or
   * both), a brand kit logo path, a connected channel's picture URL, and the
   * live media rows themselves — a Studio project keeps the paths of the
   * pictures inside it in `canvasJson` and `designSpec`.
   */
  private async collectLiveReferences() {
    const ids = new Set<string>();
    const paths = new Set<string>();

    // Only the paths of removable rows matter, so collect those first and test
    // referring text against that set, rather than trying to parse every
    // format a path can appear in.
    const candidateRows = await this._prisma.model.media.findMany({
      where: { deletedAt: { not: null } },
      select: { path: true, thumbnail: true },
    });
    const pendingPaths = [
      ...new Set(
        candidateRows
          .flatMap((row) => [row.path, row.thumbnail])
          .filter(Boolean) as string[]
      ),
    ];

    const pendingObjects = [...new Set(pendingPaths.map(storedObjectOf))];

    // A substring match, deliberately blunt: a false positive keeps a file, a
    // false negative deletes one that is still in use.
    const addPathsFrom = (text: string | null | undefined) => {
      if (!text) {
        return;
      }
      for (const path of pendingPaths) {
        if (text.includes(path)) {
          paths.add(path);
        }
      }
      for (const object of pendingObjects) {
        if (text.includes(object)) {
          paths.add(object);
        }
      }
    };

    const [users, agencies, oauthApps, brandKits] = await Promise.all([
      this._prisma.model.user.findMany({
        where: { pictureId: { not: null } },
        select: { pictureId: true },
      }),
      this._prisma.model.socialMediaAgency.findMany({
        where: { logoId: { not: null } },
        select: { logoId: true },
      }),
      this._prisma.model.oAuthApp.findMany({
        where: { pictureId: { not: null } },
        select: { pictureId: true },
      }),
      this._prisma.model.brandKit.findMany({
        select: { logoPath: true },
      }),
    ]);

    for (const row of users) {
      if (row.pictureId) ids.add(row.pictureId);
    }
    for (const row of agencies) {
      if (row.logoId) ids.add(row.logoId);
    }
    for (const row of oauthApps) {
      if (row.pictureId) ids.add(row.pictureId);
    }
    for (const row of brandKits) {
      addPathsFrom(row.logoPath);
    }

    // Posts, in batches: `image` is arbitrary JSON and there can be a lot of
    // them. Ids inside it are matched as text for the same reason.
    const POST_BATCH = 500;
    let postCursor: string | undefined;
    for (;;) {
      const posts = await this._prisma.model.post.findMany({
        select: { id: true, image: true },
        orderBy: { id: 'asc' },
        take: POST_BATCH,
        ...(postCursor ? { cursor: { id: postCursor }, skip: 1 } : {}),
      });
      if (!posts.length) {
        break;
      }
      postCursor = posts[posts.length - 1].id;
      for (const post of posts) {
        addPathsFrom(post.image);
        if (post.image) {
          for (const candidateId of extractIds(post.image)) {
            ids.add(candidateId);
          }
        }
      }
      if (posts.length < POST_BATCH) {
        break;
      }
    }

    // Live media rows: a Studio project holds the pictures it was built from.
    const LIVE_BATCH = 500;
    let mediaCursor: string | undefined;
    for (;;) {
      const live = await this._prisma.model.media.findMany({
        where: { deletedAt: null },
        select: {
          id: true,
          path: true,
          thumbnail: true,
          canvasJson: true,
          designSpec: true,
        },
        orderBy: { id: 'asc' },
        take: LIVE_BATCH,
        ...(mediaCursor ? { cursor: { id: mediaCursor }, skip: 1 } : {}),
      });
      if (!live.length) {
        break;
      }
      mediaCursor = live[live.length - 1].id;
      for (const row of live) {
        if (row.path) paths.add(storedObjectOf(row.path));
        if (row.thumbnail) paths.add(storedObjectOf(row.thumbnail));
        addPathsFrom(row.canvasJson);
        addPathsFrom(
          row.designSpec ? JSON.stringify(row.designSpec) : null
        );
      }
      if (live.length < LIVE_BATCH) {
        break;
      }
    }

    // Connected channels keep the avatar as a URL, which contains the path.
    const integrations = await this._prisma.model.integration.findMany({
      where: { picture: { not: null } },
      select: { picture: true },
    });
    for (const row of integrations) {
      addPathsFrom(row.picture);
    }

    return { ids, paths };
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Every uuid appearing in a blob of text — a post's image list holds them. */
const extractIds = (text: string): string[] => text.match(UUID) ?? [];

/**
 * The stored object a URL names: its path, whatever host it was written
 * with. Storage deletes by this alone, so references are compared by it too.
 * A thumbnail is a URL its owner sets: the same file under another host was
 * "a different path nothing refers to", and the sweep deleted a file that
 * belonged to another organisation.
 */
export const storedObjectOf = (path: string): string => {
  try {
    return new URL(path).pathname;
  } catch {
    return path;
  }
};

/** A URL on a host that is not ours names nothing in our storage. */
const namesForeignHost = (path: string): boolean => {
  try {
    new URL(path);
  } catch {
    return false;
  }
  return !isOwnMediaUrl(path);
};
