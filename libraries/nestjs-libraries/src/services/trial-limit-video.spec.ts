import { videoNotInTrial } from './trial-limit-refusal';

// A video model the trial does not include answers 406, and the app offered
// every member "End my trial", which only an admin may do.
describe('a video the trial does not include', () => {
  it('tells a plain member they cannot manage billing', () => {
    const err = videoNotInTrial({ isTrailing: true, users: [{ role: 'USER' }] });
    expect(err.getStatus()).toBe(406);
    expect(err.getResponse()).toEqual({
      statusCode: 406,
      message: 'This video is not available in trial mode',
      canManageBillingUi: false,
    });
  });

  it('tells an admin they can', () => {
    expect((videoNotInTrial({ users: [{ role: 'ADMIN' }] }).getResponse() as any).canManageBillingUi).toBe(true);
  });

  it('says nothing about it without a member (API key, OAuth)', () => {
    expect(videoNotInTrial({}).getResponse()).not.toHaveProperty('canManageBillingUi');
  });
});
