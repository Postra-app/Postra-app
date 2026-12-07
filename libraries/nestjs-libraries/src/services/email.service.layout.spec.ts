import { EmailService } from './email.service';

// The mail's card is `width: 100%` with `padding: 2rem`. In a mail client
// that ignores the wrapper's display:flex the card is a plain block, and in
// the default content-box it ran 24 px past a 390 px screen (every mail:
// activation, password reset). border-box keeps the padding inside.
describe('EmailService layout', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('sizes the background and the card with their padding inside the width', async () => {
    process.env.EMAIL_PROVIDER = '';
    process.env.EMAIL_FROM_ADDRESS = 'no-reply@example.com';
    process.env.EMAIL_FROM_NAME = 'Postra';
    let html = '';
    const s = new EmailService({} as never);
    s.emailService = {
      name: 'test',
      validateEnvKeys: [],
      sendEmail: async (_to: string, _subject: string, body: string) => {
        html = body;
        return {};
      },
    } as never;

    expect(await s.sendEmailSync('user@example.com', 'Confirm your email address', '<p>x</p>')).toBe(true);
    const boxes = [...html.matchAll(/<div style="([^"]*)"/g)].map((m) => m[1].replace(/\s+/g, ' '));
    const padded = boxes.filter((style) => /padding: 2rem/.test(style));
    expect(padded).toHaveLength(2);
    for (const style of padded) expect(style).toContain('box-sizing: border-box');
  });
});
