import {
  codeOfError,
  flushFeatureEvents,
  reportFeature,
  setFeatureReporter,
} from './report.feature';

describe('reportFeature', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    setFeatureReporter(undefined);
    flushFeatureEvents();
  });
  afterEach(() => jest.useRealTimers());

  it('sends what it collected a moment later, in one batch', () => {
    const sent = jest.fn().mockResolvedValue(undefined);
    setFeatureReporter(sent);
    const startedAt = Date.now();
    jest.setSystemTime(startedAt + 1500);
    reportFeature('studio.export.image', 'ok', { startedAt });
    reportFeature('studio.download', 'failed', { code: 'SecurityError' });
    expect(sent).not.toHaveBeenCalled();
    jest.advanceTimersByTime(2000);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0][0]).toEqual([
      { feature: 'studio.export.image', outcome: 'ok', durationMs: 1500 },
      { feature: 'studio.download', outcome: 'failed', code: 'SecurityError' },
    ]);
  });

  it('keeps events from before the reporter mounted', () => {
    reportFeature('page.crash', 'failed', { code: 'TypeError:studio' });
    const sent = jest.fn().mockResolvedValue(undefined);
    setFeatureReporter(sent);
    expect(sent.mock.calls[0][0]).toEqual([
      { feature: 'page.crash', outcome: 'failed', code: 'TypeError:studio' },
    ]);
  });

  it('never throws when sending fails', () => {
    setFeatureReporter(() => {
      throw new Error('offline');
    });
    expect(() => {
      reportFeature('media.upload.browser', 'failed');
      jest.advanceTimersByTime(2000);
    }).not.toThrow();
  });

  it('takes the error name, never its message', () => {
    expect(codeOfError(new TypeError('jane@example.com is undefined'))).toBe(
      'TypeError'
    );
    expect(codeOfError('boom')).toBe('Error');
    expect(codeOfError({ name: 'Abort Error!' })).toBe('Abort_Error_');
  });
});
