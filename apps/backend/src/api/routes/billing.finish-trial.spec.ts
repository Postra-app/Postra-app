jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

import { BillingController } from './billing.controller';

// Ending the trial charges the card, and nothing recorded who did
// it or when — on a test organisation it could not be told whether the
// button was clicked.
describe('POST /billing/finish-trial', () => {
  it('records who ended the trial and the result', async () => {
    const record = jest.fn();
    const controller = new BillingController(
      {} as any,
      { finishTrial: jest.fn().mockResolvedValue({ finish: true }) } as any,
      {} as any,
      { record } as any,
      {} as any, {} as any, {} as any
    );

    await expect(
      controller.finishTrial({ id: 'org-1', paymentId: 'cus_1' } as any, { id: 'user-1' } as any)
    ).resolves.toEqual({ finish: true });

    expect(record).toHaveBeenCalledWith({
      action: 'billing.finish-trial',
      organizationId: 'org-1',
      userId: 'user-1',
      metadata: { finish: true, reason: undefined },
    });
  });

  // The page gets a 200 with reason "error"; Admin -> Features must see it
  // as a failure, not as a trial that ended.
  it('records a Stripe failure as a failed use', async () => {
    const controller = new BillingController(
      {} as any,
      { finishTrial: jest.fn().mockRejectedValue(new Error('stripe down')) } as any,
      {} as any,
      { record: jest.fn() } as any,
      {} as any, {} as any, {} as any
    );
    const req: { featureOutcome?: unknown } = {};
    await expect(
      controller.finishTrial({ id: 'org-1', paymentId: 'cus_1' } as any, { id: 'user-1' } as any, req)
    ).resolves.toEqual({ finish: false, reason: 'error' });
    expect(req.featureOutcome).toEqual({ outcome: 'failed', code: 'FINISH_TRIAL_ERROR' });
  });
});
