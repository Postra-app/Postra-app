import { defaultPayloadConverter } from '@temporalio/common';
import { EmailActivity } from './email.activity';

// The digest's sendEmailAsync returned what EmailService.sendEmail returns:
// the handle of the send-email workflow from signalWithStart, a client object
// Temporal cannot store as the activity's result. The mail was queued, then
// the activity failed and was retried, queueing the same digest again, and
// the digest workflow failed ("Unable to convert [object Object] to payload",
// production 2026-11-28 and 2026-11-29).
describe('the digest mail activity', () => {
  it('returns a result Temporal can store, whatever the queueing call returns', async () => {
    const handle: Record<string, unknown> = { workflowId: 'send_email' };
    handle.client = { connection: { handle } };
    handle.signal = () => undefined;
    const sendEmail = jest.fn().mockResolvedValue(handle);
    const activity = new EmailActivity({ sendEmail } as never, {} as never);

    const result = await activity.sendEmailAsync('a@example.com', 'Subject', '<p>Hi</p>', 'bottom');

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(() => defaultPayloadConverter.toPayload(result)).not.toThrow();
  });
});
