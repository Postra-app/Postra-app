import { Injectable } from '@nestjs/common';
import { PrismaService } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import {
  buildConnectFunnel,
  CONNECT_FUNNEL_FEATURES,
  summariseConnectFunnel,
} from '@gitroom/nestjs-libraries/feature-events/connect.funnel';
import {
  buildAccountTimeline,
  summariseSession,
  TimelineEvent,
} from '@gitroom/nestjs-libraries/feature-events/session.timeline';
import { setFeatureEventSink } from '@gitroom/nestjs-libraries/feature-events/feature-events.record';

/** How long a feature event is kept: the policy's "technical logs". */
export const FEATURE_EVENT_RETENTION_DAYS = 90;

/** Events read for one account's first visits: three visits are far fewer. */
const FIRST_SESSION_EVENTS = 500;

export interface FeatureHealthRow {
  feature: string;
  ok: number;
  rejected: number;
  failed: number;
  organizations: number;
  p50Ms: number | null;
  p95Ms: number | null;
  lastFailedAt: Date | null;
  lastFailedCode: string | null;
}

const toNumber = (value: unknown) =>
  value === null || value === undefined ? null : Number(value);

@Injectable()
export class FeatureEventsService {
  constructor(private _prisma: PrismaService) {
    // Plug the module-level recorder into the database, in every process
    // that loads the database module: the backend for requests and assistant
    // tools, the orchestrator for publishing.
    setFeatureEventSink((event) =>
      this._prisma.featureEvent.create({
        data: {
          feature: event.feature,
          outcome: event.outcome,
          code: event.code ?? null,
          durationMs: event.durationMs ?? null,
          client: event.client,
          source: event.source,
          provider: event.provider ?? null,
          browser: event.browser ?? null,
          flow: event.flow ?? null,
          organizationId: event.organizationId ?? null,
          userId: event.userId ?? null,
          traceId: event.traceId ?? null,
          ...(event.createdAt ? { createdAt: event.createdAt } : {}),
        },
      })
    );
  }

  /**
   * Each feature over the last `hours`: uses by outcome, how many
   * organisations used it, how long it took and its last failure. One query,
   * so the numbers in a row agree with each other.
   */
  async health(hours: number): Promise<FeatureHealthRow[]> {
    const since = new Date(Date.now() - hours * 3_600_000);
    const rows = await this._prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT
        "feature",
        count(*) FILTER (WHERE "outcome" = 'ok') AS "ok",
        count(*) FILTER (WHERE "outcome" = 'rejected') AS "rejected",
        count(*) FILTER (WHERE "outcome" = 'failed') AS "failed",
        count(DISTINCT "organizationId") AS "organizations",
        percentile_cont(0.5) WITHIN GROUP (ORDER BY "durationMs") AS "p50Ms",
        percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs") AS "p95Ms",
        max("createdAt") FILTER (WHERE "outcome" = 'failed') AS "lastFailedAt",
        (array_agg("code" ORDER BY "createdAt" DESC)
          FILTER (WHERE "outcome" = 'failed'))[1] AS "lastFailedCode"
      FROM "FeatureEvent"
      WHERE "createdAt" >= ${since}
      GROUP BY "feature"
      ORDER BY "failed" DESC, "rejected" DESC, "feature" ASC
    `;
    return rows.map((r) => ({
      feature: String(r.feature),
      ok: Number(r.ok),
      rejected: Number(r.rejected),
      failed: Number(r.failed),
      organizations: Number(r.organizations),
      p50Ms: toNumber(r.p50Ms) === null ? null : Math.round(Number(r.p50Ms)),
      p95Ms: toNumber(r.p95Ms) === null ? null : Math.round(Number(r.p95Ms)),
      lastFailedAt: (r.lastFailedAt as Date) ?? null,
      lastFailedCode: (r.lastFailedCode as string) ?? null,
    }));
  }

  /** The uses behind a row: newest first, with the organisation's name. */
  async events(options: {
    hours: number;
    feature?: string;
    outcome?: string;
    organizationId?: string;
    skip: number;
    limit: number;
  }) {
    const where = {
      createdAt: { gte: new Date(Date.now() - options.hours * 3_600_000) },
      ...(options.feature ? { feature: options.feature } : {}),
      ...(options.outcome ? { outcome: options.outcome } : {}),
      ...(options.organizationId
        ? { organizationId: options.organizationId }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this._prisma.featureEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: options.skip,
        take: options.limit,
      }),
      this._prisma.featureEvent.count({ where }),
    ]);
    const orgIds = [
      ...new Set(rows.map((r) => r.organizationId).filter(Boolean)),
    ] as string[];
    const orgs = orgIds.length
      ? await this._prisma.organization.findMany({
          where: { id: { in: orgIds } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(orgs.map((o) => [o.id, o.name]));
    return {
      total,
      items: rows.map((r) => ({
        ...r,
        organizationName: r.organizationId
          ? names.get(r.organizationId) ?? null
          : null,
      })),
    };
  }

  /**
   * Where each attempt to connect a channel stopped over the last `hours`
   * (connect.funnel.ts), with the organisation's name. The window reaches a
   * little further back, so an attempt that began just before it is not cut
   * in half; only attempts that moved inside the window are returned.
   */
  async connectFunnel(hours: number) {
    const since = new Date(Date.now() - hours * 3_600_000);
    const rows = await this._prisma.featureEvent.findMany({
      where: {
        createdAt: { gte: new Date(since.getTime() - 3_600_000) },
        feature: { in: CONNECT_FUNNEL_FEATURES },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        createdAt: true,
        feature: true,
        outcome: true,
        code: true,
        client: true,
        provider: true,
        browser: true,
        flow: true,
        organizationId: true,
      },
    });
    const funnel = buildConnectFunnel(rows);
    const attempts = funnel.attempts.filter((a) => a.lastAt >= since);
    const orgIds = [...new Set(attempts.map((a) => a.organizationId))];
    const orgs = orgIds.length
      ? await this._prisma.organization.findMany({
          where: { id: { in: orgIds } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(orgs.map((o) => [o.id, o.name]));
    return {
      summary: summariseConnectFunnel(
        attempts,
        rows.filter(
          (row) =>
            row.createdAt >= since &&
            !row.organizationId &&
            row.feature === 'channels.connect.return'
        ).length
      ),
      attempts: attempts.map((a) => ({
        ...a,
        organizationName: names.get(a.organizationId) ?? null,
      })),
    };
  }

  /**
   * The first visits of every account opened in the last `days`, screen by
   * screen (session.timeline.ts): where a new account went and where it
   * stopped. Newest account first; a few visits each, so the answer stays
   * small.
   */
  async firstSessions(days: number, visitsPerAccount = 3) {
    const since = new Date(Date.now() - days * 86_400_000);
    const orgs = await this._prisma.organization.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, name: true, createdAt: true },
    });
    if (!orgs.length) return [];
    // The start of each account's life, read account by account: one limit
    // for all of them would be used up by the busiest and leave the newest
    // with no visits at all.
    const byOrg = new Map<string, TimelineEvent[]>();
    for (let i = 0; i < orgs.length; i += 10) {
      await Promise.all(
        orgs.slice(i, i + 10).map(async (org) => {
          byOrg.set(
            org.id,
            await this._prisma.featureEvent.findMany({
              where: { organizationId: org.id, createdAt: { gte: since } },
              orderBy: { createdAt: 'asc' },
              take: FIRST_SESSION_EVENTS,
              select: {
                createdAt: true,
                feature: true,
                outcome: true,
                code: true,
                durationMs: true,
                client: true,
                provider: true,
                browser: true,
                userId: true,
              },
            })
          );
        })
      );
    }
    return orgs.map((org) => {
      const sessions = buildAccountTimeline(byOrg.get(org.id) ?? []);
      return {
        organizationId: org.id,
        organizationName: org.name,
        createdAt: org.createdAt,
        visits: sessions.length,
        sessions: sessions.slice(0, visitsPerAccount).map((session) => ({
          startedAt: session.startedAt,
          endedAt: session.endedAt,
          client: session.client,
          browser: session.browser,
          lastScreen: session.lastScreen,
          left: session.left,
          line: summariseSession(session),
          steps: session.steps,
        })),
      };
    });
  }

  /** Housekeeping: rows past the retention period go. */
  async purgeOlderThan(days = FEATURE_EVENT_RETENTION_DAYS) {
    const { count } = await this._prisma.featureEvent.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - days * 86_400_000) } },
    });
    return count;
  }
}
