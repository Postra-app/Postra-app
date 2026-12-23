import nodemailer from 'nodemailer';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { EmailInterface } from '@gitroom/nestjs-libraries/emails/email.interface';
import { mailMessage } from '@gitroom/nestjs-libraries/emails/mail.message';

type Sender = Pick<SESv2Client, 'send' | 'config'>;

/**
 * Mail through the Amazon SES API instead of its SMTP server.
 *
 * The request is signed with whatever credentials the AWS SDK finds: on EC2
 * or ECS the role of the machine, which AWS hands out for a few hours at a
 * time. Nothing to store, and nothing that stops working on the day a
 * password is replaced. The role needs ses:SendRawEmail on the sending
 * identity.
 *
 * nodemailer still builds the message (headers, the text and html parts), so
 * it is the same mail as over SMTP.
 */
export class SesProvider implements EmailInterface {
  name = 'ses';
  validateEnvKeys = ['EMAIL_SES_REGION'];
  private _transporter?: ReturnType<typeof nodemailer.createTransport>;

  // A client can be passed in by a test; the real one is made on first use.
  constructor(private _client?: Sender) {}

  private transporter() {
    if (!this._transporter) {
      const sesClient =
        this._client ??
        new SESv2Client({
          region: process.env.EMAIL_SES_REGION,
          // Activation and password-reset mails are sent inside the request,
          // three tries each: a slow answer must not hold it for minutes.
          maxAttempts: 2,
          requestHandler: { connectionTimeout: 10_000, requestTimeout: 30_000 },
        });
      this._transporter = nodemailer.createTransport({
        SES: { sesClient, SendEmailCommand },
      });
    }
    return this._transporter;
  }

  async sendEmail(
    to: string,
    subject: string,
    html: string,
    emailFromName: string,
    emailFromAddress: string,
    replyTo?: string
  ) {
    return this.transporter().sendMail(
      mailMessage(to, subject, html, emailFromName, emailFromAddress, replyTo)
    );
  }
}
