import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { EmailService } from '@gitroom/nestjs-libraries/services/email.service';
import { SesProvider } from './ses.provider';
import { isUndeliverable, mailRegion } from './undeliverable.address';

// Mail through the Amazon SES API, signed by the role of the machine the app
// runs on: no user name and password of a mail server to store or rotate.
describe('SesProvider', () => {
  const sent: SendEmailCommand[] = [];
  const client = {
    config: { region: async () => 'eu-west-1' },
    send: jest.fn(async (command: SendEmailCommand) => {
      sent.push(command);
      return { MessageId: '0102018f-test' };
    }),
  };
  beforeEach(() => {
    sent.length = 0;
    client.send.mockClear();
  });

  const mail = (replyTo?: string) =>
    new SesProvider(client as never).sendEmail(
      'someone@example.com',
      'Activate your account',
      '<p>Click <a href="https://app.example.com/a">here</a></p>',
      'Postra',
      'no-reply@example.com',
      replyTo
    );

  it('hands SES one raw message: sender, recipient, subject, text and html', async () => {
    await mail();
    expect(client.send).toHaveBeenCalledTimes(1);
    const input = sent[0].input;
    expect(input.FromEmailAddress).toBe('Postra <no-reply@example.com>');
    expect(input.Destination?.ToAddresses).toEqual(['someone@example.com']);
    const raw = Buffer.from(input.Content!.Raw!.Data!).toString('utf8');
    expect(raw).toMatch(/^From: Postra <no-reply@example\.com>\r?$/m);
    expect(raw).toMatch(/^To: someone@example\.com\r?$/m);
    expect(raw).toMatch(/^Subject: Activate your account\r?$/m);
    expect(raw).toContain('Content-Type: text/plain');
    expect(raw).toContain('Content-Type: text/html');
    // the plain part is text, never the markup
    const plain = raw.split('Content-Type: text/html')[0];
    expect(plain).toContain('https://app.example.com/a');
    expect(plain).not.toContain('<p>');
    expect(raw).not.toMatch(/^Reply-To:/m);
  });

  it('sends the reply-to address', async () => {
    await mail('customer@example.com');
    const raw = Buffer.from(sent[0].input.Content!.Raw!.Data!).toString('utf8');
    expect(raw).toMatch(/^Reply-To: customer@example\.com\r?$/m);
  });

  it('answers with the id SES gave the message', async () => {
    const info = await mail();
    expect(info.messageId).toContain('0102018f-test');
  });

  it('a refusal by SES is an error, so the caller can try again or say so', async () => {
    client.send.mockRejectedValueOnce(
      Object.assign(new Error('Email address is not verified.'), { name: 'MessageRejected' })
    );
    await expect(mail()).rejects.toThrow('Email address is not verified.');
  });

  it('is chosen with EMAIL_PROVIDER=ses and asks only for the region', () => {
    const provider = EmailService.prototype.selectProvider.call({}, 'ses');
    expect(provider).toBeInstanceOf(SesProvider);
    expect(provider.validateEnvKeys).toEqual(['EMAIL_SES_REGION']);
  });
});

// The suppression list is asked in the region mail is sent from. With SMTP
// that region is read from the host name; with the API there is no host.
describe('the suppression list, when mail goes through the SES API', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('is asked in EMAIL_SES_REGION', async () => {
    delete process.env.EMAIL_HOST;
    process.env.EMAIL_PROVIDER = 'ses';
    process.env.EMAIL_SES_REGION = 'eu-west-1';
    const lookup = { send: jest.fn().mockResolvedValue({}) };
    expect(await isUndeliverable('typo@example.com', { client: lookup })).toBe(true);
    expect(lookup.send).toHaveBeenCalledTimes(1);
  });

  // An installation that moved from SES SMTP may still carry the old host.
  it('is asked in EMAIL_SES_REGION even when an SMTP host of another region is left behind', async () => {
    process.env.EMAIL_HOST = 'email-smtp.us-east-1.amazonaws.com';
    process.env.EMAIL_PROVIDER = 'ses';
    process.env.EMAIL_SES_REGION = 'eu-west-1';
    expect(mailRegion()).toBe('eu-west-1');
  });

  it('is asked in the region of the SMTP host when mail goes over SMTP', async () => {
    process.env.EMAIL_HOST = 'email-smtp.eu-west-2.amazonaws.com';
    process.env.EMAIL_PROVIDER = 'nodemailer';
    process.env.EMAIL_SES_REGION = 'eu-west-1';
    expect(mailRegion()).toBe('eu-west-2');
  });

  it('is not asked when mail goes through another server', async () => {
    delete process.env.EMAIL_HOST;
    process.env.EMAIL_PROVIDER = 'nodemailer';
    process.env.EMAIL_SES_REGION = 'eu-west-1';
    const lookup = { send: jest.fn().mockResolvedValue({}) };
    expect(await isUndeliverable('typo@example.com', { client: lookup })).toBe(false);
    expect(lookup.send).not.toHaveBeenCalled();
  });
});
