import { Command, Option } from '../command.service';
import { Injectable } from '@nestjs/common';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { EmailService } from '@gitroom/nestjs-libraries/services/email.service';
import {
  WELCOME_SUBJECT,
  welcomeMailHtml,
} from '@gitroom/nestjs-libraries/emails/welcome.mail';
import { APPLY } from '../cli.args';

// The welcome mail goes out by itself at the start of a trial or with a
// first payment. This sends it by hand to an organisation that started
// before the mail existed. It is still one per organisation: an organisation
// that has had it is skipped.
@Injectable()
export class SendWelcomeMail {
  constructor(
    private _organizationService: OrganizationService,
    private _emailService: EmailService
  ) {}

  @Command({
    command: 'send-welcome-mail',
    describe:
      'Send the welcome mail to the members of one organisation that has not had it. Dry-run unless --apply. Usage: send-welcome-mail --org=<organisation id> [--apply]',
  })
  async run(
    @Option({
      name: 'org',
      type: 'string',
      requiresArg: true,
      describe: 'Id of the organisation',
    })
    id: string | undefined,
    @Option(APPLY) apply: boolean
  ) {
    const orgId = (id || '').trim();
    if (!orgId) {
      console.error(
        '[send-welcome-mail] missing --org=<organisation id>. Usage: send-welcome-mail --org=<organisation id> [--apply]'
      );
      return false;
    }

    const org = await this._organizationService.getOrgById(orgId);
    if (!org) {
      console.error(`[send-welcome-mail] no organisation ${orgId}`);
      return false;
    }
    const recipients = (
      (await this._organizationService.getMailRecipients(orgId))?.users || []
    ).map((u) => u.user.email);
    console.log(
      `[send-welcome-mail] ${apply ? 'APPLY' : 'DRY-RUN'} - organisation ${orgId}, ${recipients.length} recipient(s), welcomed before: ${
        org.welcomeMailAt ? org.welcomeMailAt.toISOString() : 'no'
      }`
    );
    if (org.welcomeMailAt) {
      console.log('[send-welcome-mail] already sent - nothing to do.');
      return true;
    }
    if (!recipients.length) {
      console.log('[send-welcome-mail] nobody to send it to.');
      return true;
    }
    if (!apply) {
      console.log(
        '[send-welcome-mail] DRY-RUN only - nothing sent. Re-run with --apply to send.'
      );
      return true;
    }

    // The same claim the automatic send makes, so the two cannot both send.
    if (!(await this._organizationService.claimWelcomeMail(orgId))) {
      console.log('[send-welcome-mail] sent meanwhile - nothing to do.');
      return true;
    }
    const html = welcomeMailHtml({
      frontendUrl: process.env.FRONTEND_URL || '',
      canReply: !!process.env.EMAIL_REPLY_TO,
    });
    let sent = 0;
    for (const to of recipients) {
      // Straight to the provider: the mail queue is a Temporal workflow, and
      // commands run without Temporal.
      if (await this._emailService.sendEmailSync(to, WELCOME_SUBJECT, html)) {
        sent++;
      }
    }
    if (!sent) {
      await this._organizationService.releaseWelcomeMail(orgId);
      console.error(
        '[send-welcome-mail] the mail provider took none of them - not marked as sent.'
      );
      return false;
    }
    console.log(
      `[send-welcome-mail] sent to ${sent} of ${recipients.length} recipient(s).`
    );
    return true;
  }
}
