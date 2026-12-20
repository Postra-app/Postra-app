import { Command, Option } from '../command.service';
import { Injectable } from '@nestjs/common';
import {
  DEFAULT_RETENTION,
  MaintenanceService,
  RetentionWindows,
} from '@gitroom/nestjs-libraries/database/prisma/maintenance/maintenance.service';
import { APPLY, countFlag } from '../cli.args';

const days = (name: string, fallback: number, what: string) =>
  countFlag(name, fallback, `Days to keep ${what}`);

@Injectable()
export class PurgeOldRecords {
  constructor(private _maintenance: MaintenanceService) {}

  @Command({
    command: 'purge-old-records',
    describe:
      'Housekeeping. Drops Errors, AuditLog, AiUsage and handled Stripe event rows past their retention window, then removes stored objects behind media rows that were soft-deleted long enough ago and that nothing refers to any more. Three tables had no retention at all and the bucket kept every deleted upload. Push tokens of ended mobile sessions and feature events (each use of a feature and its outcome) go too. Windows: --errors-days, --audit-days, --ai-usage-days, --stripe-events-days, --media-grace-days, --push-token-days, --feature-events-days. Dry-run unless --apply.',
  })
  async run(
    @Option(days('errors-days', DEFAULT_RETENTION.errorsDays, 'publish errors'))
    errorsDays: number,
    @Option(days('audit-days', DEFAULT_RETENTION.auditDays, 'the audit log'))
    auditDays: number,
    @Option(days('ai-usage-days', DEFAULT_RETENTION.aiUsageDays, 'AI usage'))
    aiUsageDays: number,
    @Option(
      days(
        'stripe-events-days',
        DEFAULT_RETENTION.stripeEventsDays,
        'handled Stripe events'
      )
    )
    stripeEventsDays: number,
    @Option(
      days(
        'media-grace-days',
        DEFAULT_RETENTION.mediaGraceDays,
        'the files of deleted media'
      )
    )
    mediaGraceDays: number,
    @Option(
      days(
        'push-token-days',
        DEFAULT_RETENTION.pushTokenDays,
        'push tokens of ended sessions'
      )
    )
    pushTokenDays: number,
    @Option(
      days(
        'feature-events-days',
        DEFAULT_RETENTION.featureEventsDays,
        'feature events'
      )
    )
    featureEventsDays: number,
    @Option(APPLY) apply: boolean
  ) {
    const windows: RetentionWindows = {
      errorsDays,
      auditDays,
      aiUsageDays,
      stripeEventsDays,
      mediaGraceDays,
      pushTokenDays,
      featureEventsDays,
    };

    const mode = apply ? 'APPLY' : 'DRY-RUN';
    console.log(
      `[purge-old-records] ${mode} - retention: errors ${windows.errorsDays}d, audit ${windows.auditDays}d, ai-usage ${windows.aiUsageDays}d, stripe events ${windows.stripeEventsDays}d, media grace ${windows.mediaGraceDays}d, push tokens ${windows.pushTokenDays}d, feature events ${windows.featureEventsDays}d`
    );

    const purge = await this._maintenance.purgeOldRecords(apply, windows);
    console.log(
      `  rows ${apply ? 'deleted' : 'to delete'}: Errors ${
        purge.errors
      }, AuditLog ${purge.auditLog}, AiUsage ${
        purge.aiUsage
      }, StripeProcessedEvent ${purge.stripeEvents}, MobilePushToken ${
        purge.pushTokens
      }, FeatureEvent ${purge.featureEvents}`
    );

    const sweep = await this._maintenance.sweepOrphanMedia(
      apply,
      windows.mediaGraceDays
    );
    console.log(
      `  media past grace: ${sweep.candidates} row(s); still referenced, left alone: ${sweep.stillReferenced}`
    );
    console.log(
      `  objects ${apply ? 'removed' : 'to remove'}: ${sweep.removed}${
        sweep.failed ? `, failed: ${sweep.failed}` : ''
      }`
    );

    const agentThreads = await this._maintenance.purgeOrphanAgentMemory(apply);
    console.log(
      `  agent chat threads of deleted organisations ${
        apply ? 'deleted' : 'to delete'
      }: ${agentThreads}`
    );

    if (!apply) {
      console.log(
        '[purge-old-records] DRY-RUN only - nothing deleted. Re-run with --apply to persist.'
      );
    }

    return true;
  }
}
