import { Injectable, Logger } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import dayjs from 'dayjs';
import { MaintenanceService } from '@gitroom/nestjs-libraries/database/prisma/maintenance/maintenance.service';
import { CustomerMonthService } from '@gitroom/nestjs-libraries/database/prisma/customer-months/customer-month.service';
import { EmailService } from '@gitroom/nestjs-libraries/services/email.service';
import { PrismaService } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { marginAlertMail } from '@gitroom/nestjs-libraries/ai-cost/margin-alert.mail';
import * as Sentry from '@sentry/nestjs';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { AppleIapService } from '@gitroom/nestjs-libraries/services/apple/apple.iap.service';
import { compExpiredMail } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/comp-expired.mail';

// Sentry's cron monitor of the daily run. The operator's monitoring setup
// owns the monitor (slug, schedule, margins); the SDK only reports to it.
export const HOUSEKEEPING_MONITOR = 'housekeeping';

@Injectable()
@Activity()
export class HousekeepingActivity {
  private readonly _logger = new Logger(HousekeepingActivity.name);
  constructor(
    private _maintenance: MaintenanceService,
    private _customerMonths: CustomerMonthService,
    private _email: EmailService,
    private _prisma: PrismaService,
    private _subscriptions: SubscriptionService,
    private _apple: AppleIapService
  ) {}

  // The daily run reports to Sentry's cron monitor: a day without an "ok", or
  // an "error", opens an issue. When the run once broke, nothing said so for
  // a week.
  @ActivityMethod()
  async housekeepingStarted() {
    return Sentry.captureCheckIn({
      monitorSlug: HOUSEKEEPING_MONITOR,
      status: 'in_progress',
    });
  }

  @ActivityMethod()
  async housekeepingFinished(checkInId: string, ok: boolean) {
    Sentry.captureCheckIn({
      checkInId,
      monitorSlug: HOUSEKEEPING_MONITOR,
      status: ok ? 'ok' : 'error',
    });
  }

  // What `purge-old-records --apply` does, with its default windows. It
  // existed as a command only and nothing ran it, so rows outlived their
  // retention and files deleted on 2026-09-10 were still on the CDN on
  // 2026-10-04.
  @ActivityMethod()
  async purgeOldRecords() {
    const purge = await this._maintenance.purgeOldRecords(true);
    const sweep = await this._maintenance.sweepOrphanMedia(true);
    // Files no row refers to at all (a replaced thumbnail, an upload never
    // saved). A refusal (too many to be believable) fails the day, so the
    // cron monitor says so instead of the run quietly skipping it.
    const unlisted = await this._maintenance.sweepUnlistedObjects(true);
    const agentThreads = await this._maintenance.purgeOrphanAgentMemory(true);
    this._logger.log(
      `housekeeping: rows deleted Errors ${purge.errors}, AuditLog ${purge.auditLog}, AiUsage ${purge.aiUsage}, StripeProcessedEvent ${purge.stripeEvents}, MobilePushToken ${purge.pushTokens}, FeatureEvent ${purge.featureEvents}; media objects removed ${sweep.removed}${sweep.failed ? `, failed ${sweep.failed}` : ''}; unlisted objects removed ${unlisted.removed} of ${unlisted.old} old (${unlisted.bytes} B)${unlisted.failed ? `, failed ${unlisted.failed}` : ''}${unlisted.refused ? `, REFUSED ${unlisted.unreferenced} unreferenced` : ''}; agent threads of deleted organisations ${agentThreads}`
    );
    return {
      ...purge,
      removed: sweep.removed,
      failed: sweep.failed + unlisted.failed + (unlisted.refused ? 1 : 0),
      unlisted: unlisted.removed,
      agentThreads,
    };
  }

  // A still frame for videos stored without one (the ones from before
  // posters existed, or an upload whose own attempt a restart cut short).
  @ActivityMethod()
  async fillVideoPosters() {
    const report = await this._maintenance.fillVideoPosters();
    if (report.filled || report.none || report.failed) {
      this._logger.log(
        `video posters: filled ${report.filled}, no frame ${report.none}, failed ${report.failed}`
      );
    }
    return report;
  }

  // Comps given for a time (influencers: 1/3/6/12 months) come back on their
  // end date, and the administrators get one mail naming them. A failed mail
  // does not undo the revoke; the audit log has every one.
  @ActivityMethod()
  async expireComps() {
    const expired = await this._subscriptions.expireComps();
    if (!expired.length) {
      return { expired: 0 };
    }
    this._logger.log(`comp expiry: ${expired.length} organisation(s) back on Free`);
    const admins = await this._prisma.user.findMany({
      where: { isSuperAdmin: true, activated: true },
      select: { email: true },
    });
    const { subject, html } = compExpiredMail(expired);
    for (const admin of admins) {
      await this._email.sendEmailSync(admin.email, subject, html);
    }
    return { expired: expired.length };
  }

  // App Store plans whose paid period ended with no word from Apple that they
  // renewed (the expiry notification lost). See AppleIapService.expireLapsed.
  @ActivityMethod()
  async expireAppleSubscriptions() {
    const ended = await this._apple.expireLapsed();
    if (ended.length) {
      this._logger.warn(
        `App Store expiry: ${ended.length} organisation(s) back on Free without an expiry notification`
      );
    }
    return { ended: ended.length };
  }

  // What each organisation paid and cost this month (CustomerMonth, the
  // admin's "Cost & margin"); the previous month closes on the 3rd.
  @ActivityMethod()
  async recordCustomerMonths() {
    const recorded = await this._customerMonths.record();
    this._logger.log(
      `customer months: ${recorded.rows} row(s)${recorded.closed.length ? `, closed ${recorded.closed.join(', ')}` : ''}`
    );
    return recorded;
  }

  // The margin guard, daily: Postra administrators get one mail when an
  // organisation's AI cost passes 70% of what it pays, and one more past
  // 100%; for one that pays nothing, when it passes a fixed amount. At most
  // once per level per organisation per month. It only tells: no account is
  // blocked or limited because of it.
  @ActivityMethod()
  async checkAiMargins() {
    const report = await this._customerMonths.marginReport();
    const month = dayjs().format('YYYY-MM');
    const fresh: { key: string; row: (typeof report.organizations)[number] }[] = [];
    for (const row of report.organizations.filter((r) => r.alert)) {
      const level = row.share === null ? 'free' : row.share >= 1 ? 100 : 70;
      const key = `margin-alert:${row.organizationId}:${month}:${level}`;
      if (!(await ioRedis.get(key))) fresh.push({ key, row });
    }
    if (!fresh.length) {
      return { alerts: 0 };
    }
    const admins = await this._prisma.user.findMany({
      where: { isSuperAdmin: true, activated: true },
      select: { email: true },
    });
    const { subject, html } = marginAlertMail(
      fresh.map((f) => f.row),
      report
    );
    let delivered = false;
    for (const admin of admins) {
      delivered = (await this._email.sendEmailSync(admin.email, subject, html)) || delivered;
    }
    // Marked only once someone got it: a failed send is tried again
    // by the activity's retry and by tomorrow's run.
    if (!delivered) {
      throw new Error(`margin guard: alert for ${fresh.length} organisation(s) not delivered`);
    }
    for (const { key } of fresh) {
      await ioRedis.set(key, '1', 'EX', 40 * 86_400);
    }
    this._logger.log(`margin guard: ${fresh.length} organisation(s) to look at`);
    return { alerts: fresh.length };
  }
}
