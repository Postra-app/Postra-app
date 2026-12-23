import { Injectable, Logger } from '@nestjs/common';
import { EmailInterface } from '@gitroom/nestjs-libraries/emails/email.interface';
import { ResendProvider } from '@gitroom/nestjs-libraries/emails/resend.provider';
import { EmptyProvider } from '@gitroom/nestjs-libraries/emails/empty.provider';
import { NodeMailerProvider } from '@gitroom/nestjs-libraries/emails/node.mailer.provider';
import { SesProvider } from '@gitroom/nestjs-libraries/emails/ses.provider';
import { TemporalService } from 'nestjs-temporal-core';
import { timer } from '@gitroom/helpers/utils/timer';
import { escapeHtml } from '@gitroom/helpers/utils/escape.html';

// Logs must not carry full recipient addresses.
const maskEmail = (address: string) => {
  const [local, domain] = address.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
};

/**
 * A failure worth another try later: the provider could not be reached, or
 * answered "not now" (SMTP 4xx: throttling, a temporary fault). A refusal of
 * this message (SMTP 5xx: bad address, suppression list) or of our
 * credentials is not: repeating it changes nothing and would only hold up
 * the mails queued behind it.
 */
export const isTransientMailError = (err: unknown): boolean => {
  const { code, responseCode } = (err || {}) as {
    code?: string;
    responseCode?: number;
  };
  if (typeof responseCode === 'number') {
    return responseCode >= 400 && responseCode < 500;
  }
  return [
    'ECONNECTION',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ESOCKET',
    'EDNS',
    'ENOTFOUND',
    'EAI_AGAIN',
  ].includes(code || '');
};

/**
 * The mail queue of one organisation, or of Postra itself for a mail that
 * belongs to none. A queue sends one mail at a time and pauses after each, so
 * with one queue for everyone a digest waited for the mails of every other
 * customer, and a single mail the provider kept putting off held all of them
 * up for half an hour.
 */
export const mailQueueId = (organizationId?: string) =>
  `send_email_${organizationId || 'system'}`;

export type MailOutcome = { sent: boolean; transient: boolean };

@Injectable()
export class EmailService {
  private readonly _logger = new Logger(EmailService.name);
  emailService: EmailInterface;
  constructor(private _temporalService: TemporalService) {
    this.emailService = this.selectProvider(process.env.EMAIL_PROVIDER!);
    this._logger.log(`Email service provider: ${this.emailService.name}`);
    for (const key of this.emailService.validateEnvKeys) {
      if (!process.env[key]) {
        this._logger.error(`Missing environment variable: ${key}`);
      }
    }
  }

  hasProvider() {
    return !(this.emailService instanceof EmptyProvider);
  }

  selectProvider(provider: string) {
    switch (provider) {
      case 'resend':
        return new ResendProvider();
      case 'nodemailer':
        return new NodeMailerProvider();
      case 'ses':
        return new SesProvider();
      default:
        return new EmptyProvider();
    }
  }

  async sendEmail(
    to: string,
    subject: string,
    html: string,
    addTo: 'top' | 'bottom',
    replyTo?: string,
    organizationId?: string
  ) {
    return this._temporalService.client
      .getRawClient()
      ?.workflow.signalWithStart('sendEmailWorkflow', {
        taskQueue: 'main',
        workflowId: mailQueueId(organizationId),
        signal: 'sendEmail',
        args: [{ queue: [] }],
        signalArgs: [{ to, subject, html, replyTo, addTo }],
        workflowIdConflictPolicy: 'USE_EXISTING',
      });
  }

  // true once the mail was handed to the provider, false if it could not be.
  // `footer` replaces the notification-settings line, which means nothing in
  // a mail to someone who has no account yet (activation, password reset).
  async sendEmailSync(
    to: string,
    subject: string,
    html: string,
    replyTo?: string,
    footer?: string
  ): Promise<boolean> {
    return (await this.deliver(to, subject, html, replyTo, footer)).sent;
  }

  // The same send, saying also whether a failure was the provider being
  // unavailable. The mail queue (orchestrator, email.activity) asks, so that
  // an outage delays the queued mails instead of dropping them.
  async deliver(
    to: string,
    subject: string,
    html: string,
    replyTo?: string,
    footer?: string
  ): Promise<MailOutcome> {
    const notSent = { sent: false, transient: false };
    if (to.indexOf('@') === -1) {
      return notSent;
    }

    if (!process.env.EMAIL_FROM_ADDRESS || !process.env.EMAIL_FROM_NAME) {
      this._logger.error(
        'Email sender information not found in environment variables'
      );
      return notSent;
    }

    // border-box on both boxes: in a mail client that ignores display:flex
    // the card is a plain block, 100% wide plus its padding in content-box,
    // and on a 390 px screen it ended at 414 px (measured in Chromium and
    // WebKit, 7 Dec 2026). Where flex works the card shrank and fitted.
    const modifiedHtml = `
    <div style="
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
        background: linear-gradient(to bottom right, #e6f2ff, #f0e6ff);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 2rem;
        box-sizing: border-box;
    ">
        <div style="
            background-color: rgba(255, 255, 255, 0.9);
            backdrop-filter: blur(4px);
            border-radius: 0.5rem;
            box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04);
            max-width: 48rem;
            width: 100%;
            padding: 2rem;
            box-sizing: border-box;
        ">
            <h1 style="
                font-size: 1.875rem;
                font-weight: bold;
                margin-bottom: 1.5rem;
                text-align: left;
                color: #1f2937;
            ">${escapeHtml(subject)}</h1>
            
            <div style="
                margin-bottom: 2rem;
                color: #374151;
            ">
                ${html}
            </div>
            
            <div style="
                display: flex;
                align-items: center;
                border-top: 1px solid #e5e7eb;
                padding-top: 1.5rem;
            ">
                <div>
                    <h2 style="
                        font-size: 1.25rem;
                        font-weight: 600;
                        color: #1f2937;
                        margin: 0;
                    ">${process.env.EMAIL_FROM_NAME}</h2>
                    <div style="font-size: 12px">
                      ${
                        footer ??
                        `You can change your notification preferences in your <a href="${process.env.FRONTEND_URL}/settings">account settings</a>.`
                      }
                     </div>
                </div>
            </div>
        </div>
    </div>
    `;

    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.emailService.sendEmail(
          to,
          subject,
          modifiedHtml,
          process.env.EMAIL_FROM_NAME,
          process.env.EMAIL_FROM_ADDRESS,
          // The sender address usually has no mailbox: without a Reply-To,
          // a customer answering a password reset or an invitation reaches
          // nobody.
          replyTo || process.env.EMAIL_REPLY_TO || undefined
        );
        return { sent: true, transient: false };
      } catch (err) {
        lastErr = err;
        this._logger.warn(
          `Email attempt ${attempt + 1}/3 to ${maskEmail(to)} failed: ${
            (err as Error)?.message ?? err
          }`
        );
        if (attempt < 2) {
          await timer(700);
        }
      }
    }
    this._logger.error(
      `Email to ${maskEmail(to)} failed after 3 attempts: ${
        (lastErr as Error)?.message ?? lastErr
      }`
    );
    return { sent: false, transient: isTransientMailError(lastErr) };
  }
}
