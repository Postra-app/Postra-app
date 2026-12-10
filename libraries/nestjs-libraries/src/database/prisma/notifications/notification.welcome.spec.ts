import { NotificationService } from './notification.service';

// The welcome mail ("six things worth knowing") goes out once per
// organisation: under the notice that the trial has started, or on its own
// with a first payment that had no trial.

const NOTICE = {
  subject: 'Your Postra free trial has started',
  message: 'Your 5-day free trial of Postra Starter has started & ends on 15 December.',
};

function service({ welcomed = false, mailFails = false, noQueue = false } = {}) {
  const sent: Array<{ to: string; subject: string; html: string }> = [];
  const email = {
    sendEmail: jest.fn(async (to: string, subject: string, html: string) => {
      if (mailFails) throw new Error('the mail queue is down');
      // Without a Temporal client the mail queue takes nothing and says so
      // by answering nothing.
      if (noQueue) return undefined;
      sent.push({ to, subject, html });
      return { workflowId: 'send_email' };
    }),
  };
  let claimed = welcomed;
  const orgs = {
    getAllUsersOrgs: jest.fn(async () => ({
      users: [
        { user: { email: 'owner@example.com', sendSuccessEmails: false, sendFailureEmails: false } },
        { user: { email: 'member@example.com', sendSuccessEmails: false, sendFailureEmails: false } },
      ],
    })),
    claimWelcomeMail: jest.fn(async () => {
      if (claimed) return false;
      claimed = true;
      return true;
    }),
    releaseWelcomeMail: jest.fn(async () => {
      claimed = false;
    }),
  };
  const temporal = { client: { getRawClient: () => undefined } };
  const push = { notifyOrg: jest.fn().mockResolvedValue(undefined) };
  const repo = { createNotification: jest.fn().mockResolvedValue(undefined) };
  const s = new NotificationService(repo as any, email as any, orgs as any, temporal as any, push as any);
  return { s, sent, orgs, repo, isClaimed: () => claimed };
}

describe('the welcome mail', () => {
  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.example';
    process.env.EMAIL_REPLY_TO = 'hello@example.com';
  });

  it('goes with the trial notice as one mail to every member', async () => {
    const { s, sent, repo } = service();

    await expect(s.welcome('org1', NOTICE)).resolves.toBe(true);

    expect(sent.map((m) => m.to)).toEqual(['owner@example.com', 'member@example.com']);
    expect(sent[0].subject).toBe(NOTICE.subject);
    // The notice is text (escaped), the welcome under it is ours.
    expect(sent[0].html).toContain('has started &amp; ends on 15 December.');
    expect(sent[0].html).toContain('Here is how to get the most from Postra, in one minute:');
    expect(sent[0].html).toContain('href="https://app.example/agents"');
    expect(sent[0].html).toContain('Just reply to this email');
    // The list in the app shows the notice only.
    expect(repo.createNotification).toHaveBeenCalledWith('org1', NOTICE.message);
  });

  it('is not repeated: a second trial notice comes alone', async () => {
    const { s, sent } = service({ welcomed: true });

    await expect(s.welcome('org1', NOTICE)).resolves.toBe(false);

    expect(sent).toHaveLength(2);
    expect(sent[0].html).toContain('has started &amp; ends');
    expect(sent[0].html).not.toContain('in one minute');
  });

  it('goes on its own with a first payment that had no trial', async () => {
    const { s, sent, repo } = service();

    await expect(s.welcome('org1')).resolves.toBe(true);

    expect(sent[0].subject).toBe('Welcome to Postra: six things worth knowing');
    expect(sent[0].html).toContain('Welcome to Postra. Here is how to get the most from it, in one minute:');
    expect(repo.createNotification).not.toHaveBeenCalled();
  });

  // Stripe delivers a webhook again when it is slow to answer, and the first
  // payment of a customer who had a trial is a payment too.
  it('sends nothing the second time', async () => {
    const { s, sent } = service();

    await s.welcome('org1');
    await expect(s.welcome('org1')).resolves.toBe(false);

    expect(sent).toHaveLength(2);
  });

  it('does not invite a reply that would reach nobody', async () => {
    delete process.env.EMAIL_REPLY_TO;
    const { s, sent } = service();

    await s.welcome('org1');

    expect(sent[0].html).not.toContain('reply to this email');
  });

  it('can be sent later when the mail could not be queued', async () => {
    const { s, isClaimed } = service({ mailFails: true });

    await expect(s.welcome('org1')).rejects.toThrow('the mail queue is down');

    expect(isClaimed()).toBe(false);
  });

  it('is not marked as sent when there was no mail queue to take it', async () => {
    const { s, isClaimed } = service({ noQueue: true });

    await expect(s.welcome('org1')).resolves.toBe(false);

    expect(isClaimed()).toBe(false);
  });
});
