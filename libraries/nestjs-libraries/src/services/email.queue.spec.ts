import { EmailService } from './email.service';
import { NotificationService } from '../database/prisma/notifications/notification.service';

// Every mail went through one queue, so the mails of one organisation waited
// for those of all the others.
const setup = () => {
  const queues: string[] = [];
  const temporal = {
    client: {
      getRawClient: () => ({
        workflow: {
          signalWithStart: async (
            _name: string,
            options: { workflowId: string }
          ) => {
            queues.push(options.workflowId);
            return { workflowId: options.workflowId };
          },
        },
      }),
    },
  };
  const email = new EmailService(temporal as any);
  const orgs = {
    getAllUsersOrgs: async () => ({
      users: [{ user: { email: 'member@example.com', sendFailureEmails: true } }],
    }),
  };
  const notifications = new NotificationService(
    {} as any,
    email,
    orgs as any,
    temporal as any,
    {} as any
  );
  return { queues, email, notifications };
};

describe('mail queues', () => {
  it('a notification waits in the queue of its organisation only', async () => {
    const { queues, notifications } = setup();
    await notifications.sendEmailsToOrg('org-a', 'Your post failed', 'x', 'fail');
    await notifications.sendEmailsToOrg('org-b', 'Your post failed', 'x', 'fail');
    expect(queues).toEqual(['send_email_org-a', 'send_email_org-b']);
  });

  it('a mail that belongs to no organisation has a queue of its own', async () => {
    const { queues, notifications } = setup();
    await notifications.sendEmail('admin@example.com', 'Problem report', 'x');
    expect(queues).toEqual(['send_email_system']);
  });
});
