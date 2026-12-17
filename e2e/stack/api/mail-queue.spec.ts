import { expect, test } from '@playwright/test';
import { Client, Connection } from '@temporalio/client';
import { database, throwawayOrg } from '../helpers';

// The mails of one organisation never wait for another's. With one queue for
// everyone a digest (it joins at the end) waited for every mail ahead of it.
test.describe.configure({ timeout: 120_000 });

let connection: Connection;
let temporal: Client;
test.beforeAll(async () => {
  connection = await Connection.connect({
    address: process.env.TEMPORAL_ADDRESS || 'localhost:57233',
  });
  temporal = new Client({ connection, namespace: 'default' });
});
test.afterAll(() => connection.close());

const mailsSent = async (workflowId: string) => {
  const { events } = await temporal.workflow
    .getHandle(workflowId)
    .fetchHistory();
  return (events || []).filter((e) => !!e.activityTaskStartedEventAttributes).length;
};

test('an invitation goes to the queue of the organisation that sent it', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, {
    tier: 'ULTIMATE',
    totalChannels: 5,
    channels: 0,
  });
  const queue = `send_email_${org.orgId}`;
  try {
    const res = await org.api.post('/settings/team', {
      data: { email: 'queue@example.com', role: 'USER', sendEmail: true },
    });
    expect(res.status(), await res.text()).toBe(201);
    await expect
      .poll(() => mailsSent(queue).catch(() => 0), { timeout: 30_000 })
      .toBe(1);
  } finally {
    await temporal.workflow.getHandle(queue).terminate('test over').catch(() => {});
    await org.remove();
  }
});

test('forty mails of one organisation do not hold up another', async () => {
  const run = Date.now();
  const push = (queue: string, to: string) =>
    temporal.workflow.signalWithStart('sendEmailWorkflow', {
      taskQueue: 'main',
      workflowId: queue,
      signal: 'sendEmail',
      args: [{ queue: [] }],
      signalArgs: [{ to, subject: 'Queue test', html: 'x', addTo: 'bottom' }],
      workflowIdConflictPolicy: 'USE_EXISTING',
    });
  const busy = `send_email_busy-${run}`;
  const quiet = `send_email_quiet-${run}`;
  for (let i = 0; i < 40; i++) await push(busy, `busy-${i}@example.com`);
  await push(quiet, 'quiet@example.com');

  await expect
    .poll(() => mailsSent(quiet), { timeout: 15_000, intervals: [500] })
    .toBe(1);
  // 40 mails with a pause after each take about half a minute.
  expect(await mailsSent(busy)).toBeLessThan(40);
  for (const queue of [busy, quiet]) {
    await temporal.workflow.getHandle(queue).terminate('test over');
  }
});
