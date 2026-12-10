jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service',
  () => ({ OrganizationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/services/email.service', () => ({
  EmailService: class {},
}));

import { SendWelcomeMail } from './send.welcome.mail';

// Sends the welcome mail by hand to an organisation that started before the
// mail existed. It must stay one per organisation and a dry run by default.
const build = ({ welcomeMailAt = null as Date | null, taken = true } = {}) => {
  let claimed = !!welcomeMailAt;
  const orgs = {
    getOrgById: jest.fn().mockResolvedValue({ id: 'org-1', welcomeMailAt }),
    getMailRecipients: jest.fn().mockResolvedValue({
      users: [{ user: { email: 'owner@example.com' } }],
    }),
    claimWelcomeMail: jest.fn(async () => {
      if (claimed) return false;
      claimed = true;
      return true;
    }),
    releaseWelcomeMail: jest.fn(async () => {
      claimed = false;
    }),
  };
  const email = { sendEmailSync: jest.fn().mockResolvedValue(taken) };
  return { task: new SendWelcomeMail(orgs as any, email as any), orgs, email, isClaimed: () => claimed };
};

const argv = process.argv;
const run = (task: SendWelcomeMail, ...args: string[]) => {
  process.argv = ['node', 'main.js', 'send-welcome-mail', ...args];
  return task.run();
};

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  process.env.FRONTEND_URL = 'https://app.example';
});
afterEach(() => {
  process.argv = argv;
  jest.restoreAllMocks();
});

it('sends nothing without --apply', async () => {
  const { task, orgs, email } = build();

  await expect(run(task, '--org=org-1')).resolves.toBe(true);

  expect(orgs.claimWelcomeMail).not.toHaveBeenCalled();
  expect(email.sendEmailSync).not.toHaveBeenCalled();
});

it('sends the welcome to the members and marks the organisation', async () => {
  const { task, email, isClaimed } = build();

  await expect(run(task, '--org=org-1', '--apply')).resolves.toBe(true);

  expect(email.sendEmailSync).toHaveBeenCalledTimes(1);
  const [to, subject, html] = email.sendEmailSync.mock.calls[0];
  expect(to).toBe('owner@example.com');
  expect(subject).toBe('Welcome to Postra: six things worth knowing');
  expect(html).toContain('href="https://app.example/agents"');
  expect(isClaimed()).toBe(true);
});

it('skips an organisation that has had it', async () => {
  const { task, email } = build({ welcomeMailAt: new Date('2026-12-10T08:00:00Z') });

  await expect(run(task, '--org=org-1', '--apply')).resolves.toBe(true);

  expect(email.sendEmailSync).not.toHaveBeenCalled();
});

it('does not mark a mail the provider did not take', async () => {
  const { task, isClaimed } = build({ taken: false });

  await expect(run(task, '--org=org-1', '--apply')).resolves.toBe(false);

  expect(isClaimed()).toBe(false);
});

it('wants an organisation', async () => {
  const { task, orgs } = build();

  await expect(run(task)).resolves.toBe(false);

  expect(orgs.getOrgById).not.toHaveBeenCalled();
});
