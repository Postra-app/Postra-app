import {
  WELCOME_LINKS,
  welcomeMailHtml,
} from '@gitroom/nestjs-libraries/emails/welcome.mail';
import { htmlToText } from '@gitroom/helpers/utils/html.to.text';

const mail = (over: Partial<Parameters<typeof welcomeMailHtml>[0]> = {}) =>
  welcomeMailHtml({ frontendUrl: 'https://app.example/', canReply: true, ...over });

describe('the welcome mail', () => {
  it('names the six things, each in-app one with its page', () => {
    const html = mail();
    expect(html.match(/<li /g)).toHaveLength(6);
    for (const page of ['/agents', '/autopost', '/launches', '/analytics']) {
      expect(html).toContain(`href="https://app.example${page}"`);
    }
    for (const href of Object.values(WELCOME_LINKS)) {
      expect(html).toContain(`href="${href}"`);
    }
  });

  it('reads as text too: the plain part of the mail', () => {
    const text = htmlToText(mail());
    expect(text).toContain('Welcome to Postra. Here is how to get the most from it, in one minute:');
    expect(text).toContain('Ask the AI agent.');
    expect(text).toContain('The Postra team');
  });

  // The sender address has no mailbox: the sentence is true only when a
  // Reply-To takes the answer somewhere.
  it('invites a reply only when a reply would arrive', () => {
    expect(mail()).toContain('Just reply to this email');
    expect(mail({ canReply: false })).not.toContain('reply to this email');
  });

  it('does not greet twice after the trial notice', () => {
    const html = mail({ afterTrialNotice: true });
    expect(html).not.toContain('<p>Hi,</p>');
    expect(html).toContain('Here is how to get the most from Postra, in one minute:');
  });
});
