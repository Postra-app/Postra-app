import { Injectable } from '@nestjs/common';
import { escapeHtml } from '@gitroom/helpers/utils/escape.html';
import { NotificationsRepository } from '@gitroom/nestjs-libraries/database/prisma/notifications/notifications.repository';
import { EmailService } from '@gitroom/nestjs-libraries/services/email.service';
import { OrganizationRepository } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.repository';
import { TemporalService } from 'nestjs-temporal-core';
import { TypedSearchAttributes } from '@temporalio/common';
import { organizationId } from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import {
  MobilePushService,
  PushScreen,
} from '@gitroom/nestjs-libraries/database/prisma/mobile-push/mobile.push.service';

import {
  WELCOME_SUBJECT,
  welcomeMailHtml,
} from '@gitroom/nestjs-libraries/emails/welcome.mail';

export type NotificationType = 'success' | 'fail' | 'info';

export const notificationMailHtml = (message: string) =>
  escapeHtml(message).replace(/\r?\n/g, '<br/>');

@Injectable()
export class NotificationService {
  constructor(
    private _notificationRepository: NotificationsRepository,
    private _emailService: EmailService,
    private _organizationRepository: OrganizationRepository,
    private _temporalService: TemporalService,
    private _mobilePush: MobilePushService
  ) {}

  getMainPageCount(organizationId: string, userId: string) {
    return this._notificationRepository.getMainPageCount(
      organizationId,
      userId
    );
  }

  getNotificationsPaginated(organizationId: string, page: number) {
    return this._notificationRepository.getNotificationsPaginated(
      organizationId,
      page
    );
  }

  getNotifications(organizationId: string, userId: string) {
    return this._notificationRepository.getNotifications(
      organizationId,
      userId
    );
  }

  async inAppNotification(
    orgId: string,
    subject: string,
    message: string,
    sendEmail = false,
    digest = false,
    type: NotificationType = 'success',
    // Where a tap on the phone's push goes; the calendar when not given.
    screen?: PushScreen,
    // The post this is about; a tap on the push opens it.
    postId?: string
  ) {
    await this._notificationRepository.createNotification(orgId, message);

    // Mirror to mobile push (best-effort — never block the notification flow).
    this._mobilePush
      .notifyOrg(orgId, subject, message, type, screen, postId)
      .catch(() => {});

    if (!sendEmail) {
      return;
    }

    // A notification is text. It names the channel as the platform gave it
    // and repeats what a platform answered, and both went into the mail as
    // markup: a channel renamed to a link put that link, in a genuine mail
    // from us, in front of every member of the organisation. The in-app list
    // and the push show the text as it is; the mail gets it escaped.
    message = notificationMailHtml(message);

    if (digest) {
      try {
        await this._temporalService.client
          .getRawClient()
          ?.workflow.signalWithStart('digestEmailWorkflow', {
            workflowId: 'digest_email_workflow_' + orgId,
            signal: 'email',
            signalArgs: [
              [
                {
                  title: subject,
                  message,
                  type,
                },
              ],
            ],
            taskQueue: 'main',
            workflowIdConflictPolicy: 'USE_EXISTING',
            args: [{ organizationId: orgId }],
            typedSearchAttributes: new TypedSearchAttributes([
              {
                key: organizationId,
                value: orgId,
              },
            ]),
          });
      } catch (err) {}

      return;
    }

    await this.sendEmailsToOrg(orgId, subject, message, type);
  }

  /**
   * The welcome mail, once per organisation. With a `notice` (the trial has
   * started) the notice is shown in the app and its mail carries the welcome
   * below it, so a new customer gets one mail, not two; an organisation that
   * was welcomed before gets the notice alone. Without a notice (a first
   * payment with no trial) the welcome goes out on its own, or not at all
   * when it was sent before. Answers whether this call sent the welcome.
   */
  async welcome(orgId: string, notice?: { subject: string; message: string }) {
    if (notice) {
      await this.inAppNotification(
        orgId,
        notice.subject,
        notice.message,
        false,
        false,
        'info'
      );
    }
    const first = await this._organizationRepository.claimWelcomeMail(orgId);
    if (!first && !notice) {
      return false;
    }
    const html = [
      notice ? `<p>${notificationMailHtml(notice.message)}</p>` : '',
      first
        ? welcomeMailHtml({
            frontendUrl: process.env.FRONTEND_URL || '',
            canReply: !!process.env.EMAIL_REPLY_TO,
            afterTrialNotice: !!notice,
          })
        : '',
    ].join('');
    let queued = 0;
    try {
      queued = await this.sendEmailsToOrg(
        orgId,
        notice?.subject ?? WELCOME_SUBJECT,
        html,
        'info'
      );
    } catch (err) {
      if (first) {
        await this._organizationRepository.releaseWelcomeMail(orgId);
      }
      throw err;
    }
    // Nothing was queued (no mail queue to hand it to, or nobody to send it
    // to): the welcome was not sent, so the next occasion may send it.
    if (first && !queued) {
      await this._organizationRepository.releaseWelcomeMail(orgId);
      return false;
    }
    return first;
  }

  async sendEmailsToOrg(
    orgId: string,
    subject: string,
    message: string,
    type?: NotificationType
  ) {
    const userOrg = await this._organizationRepository.getAllUsersOrgs(orgId);
    // How many mails the queue took.
    let queued = 0;
    for (const user of userOrg?.users || []) {
      // 'info' type is always sent regardless of preferences
      if (type !== 'info') {
        // Filter users based on their email preferences
        if (type === 'success' && !user.user.sendSuccessEmails) {
          continue;
        }
        if (type === 'fail' && !user.user.sendFailureEmails) {
          continue;
        }
      }
      if (
        await this.sendEmail(
          user.user.email,
          subject,
          message,
          undefined,
          orgId
        )
      ) {
        queued++;
      }
    }
    return queued;
  }

  // Whether the mail queue took it: without a Temporal client there is no
  // queue, and the mail goes nowhere. `organizationId` is whose queue it
  // waits in; a mail to us (a problem report) has none.
  async sendEmail(
    to: string,
    subject: string,
    html: string,
    replyTo?: string,
    organizationId?: string
  ) {
    return !!(await this._emailService.sendEmail(
      to,
      subject,
      html,
      'top',
      replyTo,
      organizationId
    ));
  }

  hasEmailProvider() {
    return this._emailService.hasProvider();
  }
}
