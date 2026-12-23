import { htmlToText } from '@gitroom/helpers/utils/html.to.text';

/** One message, the same whichever way it leaves (SMTP or the SES API). */
export const mailMessage = (
  to: string,
  subject: string,
  html: string,
  emailFromName: string,
  emailFromAddress: string,
  replyTo?: string
) => ({
  from: `${emailFromName} <${emailFromAddress}>`, // sender address
  to: to, // list of receivers
  // Without this, replying to an operator notification goes to
  // EMAIL_FROM_ADDRESS (no-reply@, on the SES suppression list) instead of
  // to the customer the notification is about.
  ...(replyTo && { replyTo }),
  subject: subject, // Subject line
  // Never the markup itself: whatever prefers text/plain (the SES inbound
  // forwarder, notification previews, text-only clients) would render the
  // raw HTML source, and a plain part that mismatches the html one scores
  // as spam.
  text: htmlToText(html), // plain text body
  html: html, // html body
});
