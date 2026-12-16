/**
 * The daily housekeeping run: retention + media sweep, then the margin guard
 * (behind a patch; the deploy replays the live run, scripts/replay-histories.mjs), a day of sleep
 * and continue-as-new. One step failing must not skip the other.
 */
const purgeOldRecords = jest.fn();
const checkAiMargins = jest.fn();
const recordCustomerMonths = jest.fn();
const expireComps = jest.fn();
const fillVideoPosters = jest.fn();
const expireAppleSubscriptions = jest.fn();
const housekeepingStarted = jest.fn();
const housekeepingFinished = jest.fn();
const sleep = jest.fn().mockResolvedValue(undefined);
const continueAsNew = jest.fn().mockResolvedValue(undefined);
let patches: Record<string, boolean> = {};
const patched = jest.fn((id: string) => patches[id] ?? true);

jest.mock('@temporalio/workflow', () => ({
  proxyActivities: () => ({
    purgeOldRecords,
    checkAiMargins,
    recordCustomerMonths,
    expireComps,
    fillVideoPosters,
    expireAppleSubscriptions,
    housekeepingStarted,
    housekeepingFinished,
  }),
  sleep: (...a: any[]) => sleep(...a),
  continueAsNew: (...a: any[]) => continueAsNew(...a),
  patched: (id: string) => patched(id),
}));

import { housekeepingWorkflow } from './housekeeping.workflow';

beforeEach(() => {
  patches = {};
  jest.clearAllMocks();
  purgeOldRecords.mockResolvedValue({});
  checkAiMargins.mockResolvedValue({});
  recordCustomerMonths.mockResolvedValue({ rows: 0, closed: [] });
  expireComps.mockResolvedValue({ expired: 0 });
  fillVideoPosters.mockResolvedValue({ filled: 0, none: 0, failed: 0 });
  expireAppleSubscriptions.mockResolvedValue({ ended: 0 });
  housekeepingStarted.mockResolvedValue('check-in-1');
  housekeepingFinished.mockResolvedValue(undefined);
});

describe('housekeepingWorkflow', () => {
  it('records customer months before the margin guard, behind its own patch', async () => {
    await housekeepingWorkflow();
    expect(patched).toHaveBeenCalledWith('housekeeping-customer-months');
    expect(recordCustomerMonths.mock.invocationCallOrder[0]).toBeLessThan(
      checkAiMargins.mock.invocationCallOrder[0]
    );
    jest.clearAllMocks();
    patches = { 'housekeeping-customer-months': false };
    await housekeepingWorkflow();
    expect(recordCustomerMonths).not.toHaveBeenCalled();
    expect(checkAiMargins).toHaveBeenCalledTimes(1);
  });

  it('runs the margin guard when the customer months failed, and reports the day as failed', async () => {
    recordCustomerMonths.mockRejectedValue(new Error('Stripe is down'));
    await housekeepingWorkflow();
    expect(checkAiMargins).toHaveBeenCalledTimes(1);
    expect(housekeepingFinished).toHaveBeenCalledWith('check-in-1', false);
  });

  it('takes back ended comps behind its own patch', async () => {
    await housekeepingWorkflow();
    expect(patched).toHaveBeenCalledWith('housekeeping-comp-expiry');
    expect(expireComps).toHaveBeenCalledTimes(1);
    expect(housekeepingFinished).toHaveBeenCalledWith('check-in-1', true);
  });

  it('fills video posters behind its own patch; a run started before skips it', async () => {
    await housekeepingWorkflow();
    expect(patched).toHaveBeenCalledWith('housekeeping-video-posters');
    expect(fillVideoPosters).toHaveBeenCalledTimes(1);
    jest.clearAllMocks();
    patches = { 'housekeeping-video-posters': false };
    await housekeepingWorkflow();
    expect(fillVideoPosters).not.toHaveBeenCalled();
    expect(continueAsNew).toHaveBeenCalledTimes(1);
  });

  it('ends lapsed App Store plans behind its own patch; a run started before skips it', async () => {
    await housekeepingWorkflow();
    expect(patched).toHaveBeenCalledWith('housekeeping-apple-expiry');
    expect(expireAppleSubscriptions).toHaveBeenCalledTimes(1);
    jest.clearAllMocks();
    patches = { 'housekeeping-apple-expiry': false };
    await housekeepingWorkflow();
    expect(expireAppleSubscriptions).not.toHaveBeenCalled();
    expect(continueAsNew).toHaveBeenCalledTimes(1);
  });

  it('a failed App Store expiry marks the day as failed and still fills posters', async () => {
    expireAppleSubscriptions.mockRejectedValueOnce(new Error('db down'));
    await housekeepingWorkflow();
    expect(fillVideoPosters).toHaveBeenCalledTimes(1);
    expect(housekeepingFinished).toHaveBeenCalledWith('check-in-1', false);
  });

  it('a run started before comp expiry skips it', async () => {
    patches = { 'housekeeping-comp-expiry': false };
    await housekeepingWorkflow();
    expect(expireComps).not.toHaveBeenCalled();
    expect(continueAsNew).toHaveBeenCalledTimes(1);
  });

  it('a failed comp expiry marks the day as failed and still continues', async () => {
    expireComps.mockRejectedValueOnce(new Error('db down'));
    await housekeepingWorkflow();
    expect(checkAiMargins).toHaveBeenCalledTimes(1);
    expect(housekeepingFinished).toHaveBeenCalledWith('check-in-1', false);
    expect(continueAsNew).toHaveBeenCalledTimes(1);
  });

  it('a new run purges, checks margins, sleeps a day and continues as new', async () => {
    await housekeepingWorkflow();
    expect(purgeOldRecords).toHaveBeenCalledTimes(1);
    expect(patched).toHaveBeenCalledWith('housekeeping-margin-guard');
    expect(checkAiMargins).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith('1 day');
    expect(continueAsNew).toHaveBeenCalledTimes(1);
  });

  it('a run started before the margin guard skips it and still continues as new', async () => {
    patches = { 'housekeeping-margin-guard': false };
    await housekeepingWorkflow();
    expect(purgeOldRecords).toHaveBeenCalledTimes(1);
    expect(checkAiMargins).not.toHaveBeenCalled();
    expect(continueAsNew).toHaveBeenCalledTimes(1);
  });

  it('a failed purge does not skip the margin guard, and the other way round', async () => {
    purgeOldRecords.mockRejectedValueOnce(new Error('db down'));
    await housekeepingWorkflow();
    expect(checkAiMargins).toHaveBeenCalledTimes(1);

    checkAiMargins.mockRejectedValueOnce(new Error('mail down'));
    await housekeepingWorkflow();
    expect(continueAsNew).toHaveBeenCalledTimes(2);
  });

  // Sentry's cron monitor: one check-in opened before the steps
  // and closed after them, "error" as soon as one step failed, and nothing
  // reported by a run that started before the check-in shipped.
  it('reports the day to the cron monitor: ok, or error when a step failed', async () => {
    await housekeepingWorkflow();
    expect(housekeepingStarted).toHaveBeenCalledTimes(1);
    expect(housekeepingFinished).toHaveBeenCalledWith('check-in-1', true);
    expect(housekeepingStarted.mock.invocationCallOrder[0]).toBeLessThan(
      purgeOldRecords.mock.invocationCallOrder[0]
    );
    expect(housekeepingFinished.mock.invocationCallOrder[0]).toBeLessThan(
      sleep.mock.invocationCallOrder[0]
    );

    checkAiMargins.mockRejectedValueOnce(new Error('mail down'));
    await housekeepingWorkflow();
    expect(housekeepingFinished).toHaveBeenLastCalledWith('check-in-1', false);

    purgeOldRecords.mockRejectedValueOnce(new Error('db down'));
    await housekeepingWorkflow();
    expect(housekeepingFinished).toHaveBeenLastCalledWith('check-in-1', false);
  });

  it('files the sweep could not remove make the day an error', async () => {
    purgeOldRecords.mockResolvedValueOnce({ removed: 3, failed: 2 });
    await housekeepingWorkflow();
    expect(housekeepingFinished).toHaveBeenLastCalledWith('check-in-1', false);
  });

  it('a failed report does not stop the day, and an old run does not report', async () => {
    housekeepingFinished.mockRejectedValueOnce(new Error('sentry down'));
    await housekeepingWorkflow();
    expect(sleep).toHaveBeenCalledWith('1 day');
    expect(continueAsNew).toHaveBeenCalledTimes(1);

    // The opening check-in failing (worker restarts, timeouts) must not end
    // the workflow before the work: the day runs, unreported.
    housekeepingStarted.mockRejectedValueOnce(new Error('sentry down'));
    await housekeepingWorkflow();
    expect(purgeOldRecords).toHaveBeenCalledTimes(2);
    expect(checkAiMargins).toHaveBeenCalledTimes(2);
    expect(housekeepingFinished).toHaveBeenCalledTimes(1);
    expect(continueAsNew).toHaveBeenCalledTimes(2);

    patches = { 'housekeeping-check-in': false };
    await housekeepingWorkflow();
    expect(housekeepingStarted).toHaveBeenCalledTimes(2);
    expect(housekeepingFinished).toHaveBeenCalledTimes(1);
    expect(purgeOldRecords).toHaveBeenCalledTimes(3);
    expect(continueAsNew).toHaveBeenCalledTimes(3);
  });
});
