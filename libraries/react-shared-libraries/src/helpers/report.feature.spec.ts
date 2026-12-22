import {
  codeOfError,
  flushFeatureEvents,
  reportErrorShown,
  reportFeature,
  reportPageHidden,
  reportPageNotFound,
  reportPageShown,
  reportUnansweredRequest,
  setFeatureReporter,
  setPageLeaving,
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

describe('what only the browser can report', () => {
  const sentBy = () => {
    const sent = jest.fn().mockResolvedValue(undefined);
    setFeatureReporter(sent);
    return () => sent.mock.calls.flatMap((c) => c[0]);
  };
  beforeEach(() => {
    jest.useFakeTimers();
    setFeatureReporter(undefined);
    flushFeatureEvents();
    setPageLeaving(false);
  });
  afterEach(() => jest.useRealTimers());

  it('reports a request that got no answer, by reason, method and route', () => {
    const events = sentBy();
    reportUnansweredRequest({
      url: '/posts/cmh2x9k1z0001abcd?preview=true',
      method: 'GET',
      reason: 'timeout',
    });
    reportUnansweredRequest({ url: '/media', method: 'POST', reason: 'http_502' });
    jest.advanceTimersByTime(2000);
    expect(events()).toEqual([
      {
        feature: 'client.request.unanswered',
        outcome: 'failed',
        code: 'timeout:GET:_posts_:x',
      },
      {
        feature: 'client.request.unanswered',
        outcome: 'failed',
        code: 'http_502:POST:_media',
      },
    ]);
  });

  it('does not count requests the browser cancels while the page leaves', () => {
    const events = sentBy();
    setPageLeaving(true);
    reportUnansweredRequest({ url: '/posts', method: 'GET', reason: 'network' });
    setPageLeaving(false);
    jest.advanceTimersByTime(2000);
    expect(events()).toEqual([]);
  });

  it('does not report its own report going unanswered', () => {
    const events = sentBy();
    reportUnansweredRequest({
      url: '/telemetry/events',
      method: 'POST',
      reason: 'network',
    });
    jest.advanceTimersByTime(2000);
    expect(events()).toEqual([]);
  });

  it('reports an error shown and a page not found by page, without ids', () => {
    const events = sentBy();
    reportErrorShown('/launches');
    reportErrorShown('/agents/cmh2x9k1z0001abcd', 'instagram.empty');
    reportPageNotFound('/p/cmh2x9k1z0001abcd/settings');
    jest.advanceTimersByTime(2000);
    expect(events()).toEqual([
      { feature: 'ui.error.shown', outcome: 'rejected', code: '_launches' },
      { feature: 'ui.error.shown', outcome: 'rejected', code: '_agents_:x.instagram.empty' },
      { feature: 'page.not_found', outcome: 'rejected', code: '_p_:x_settings' },
    ]);
  });

  it('keeps nothing of an address but the words that are ours', () => {
    const events = sentBy();
    // A mistyped or pasted link can carry anything: an email, a name, a
    // token without digits. None of it may reach the code.
    reportPageNotFound('/alice@example.com');
    reportPageNotFound('/settings/alice/SecretTokenWithoutDigits');
    reportErrorShown('/p/abcdefghijklmnop');
    reportUnansweredRequest({
      url: 'https://app.test/api/integrations/invite/AbCdEfGhIjKlMnOp?email=alice@example.com',
      method: 'GET',
      reason: 'network',
    });
    reportUnansweredRequest({
      url: '/user/alice@example.com/abcdefghijklmnopqrstuvwxyzabcdef',
      method: 'GET',
      reason: 'network',
    });
    jest.advanceTimersByTime(2000);
    expect(events().map((e) => e.code)).toEqual([
      '_:x',
      '_settings_:x_:x',
      '_p_:x',
      'network:GET:_api_integrations_invite_:x',
      'network:GET:_user_:x_:x',
    ]);
  });

  // Somebody registered, looked around and left: the timeline says where.
  describe('the timeline of a session', () => {
    beforeEach(() => {
      // Start with no screen up and nothing queued from the test before.
      setFeatureReporter(jest.fn().mockResolvedValue(undefined));
      reportPageHidden();
      setFeatureReporter(undefined);
    });

    it('reports each screen as it comes up, without ids', () => {
      const events = sentBy();
      reportPageShown('/launches');
      reportPageShown('/p/cmh2x9k1z0001abcd?token=secret');
      jest.advanceTimersByTime(2000);
      expect(events()).toEqual([
        { feature: 'page.view', outcome: 'ok', code: '_launches' },
        { feature: 'page.view', outcome: 'ok', code: '_p_:x' },
      ]);
    });

    it('counts the same screen twice in a row as one visit', () => {
      const events = sentBy();
      reportPageShown('/settings');
      reportPageShown('/settings');
      jest.advanceTimersByTime(2000);
      expect(events()).toHaveLength(1);
    });

    it('says at once which screen was up when the tab was left, and for how long', () => {
      const events = sentBy();
      const start = Date.now();
      reportPageShown('/billing', start);
      jest.setSystemTime(start + 40_000);
      reportPageHidden();
      // No timer: nothing runs after a tab is closed.
      expect(events()).toEqual([
        { feature: 'page.view', outcome: 'ok', code: '_billing' },
        { feature: 'page.left', outcome: 'ok', code: '_billing', durationMs: 40_000 },
      ]);
    });

    it('reports the screen again when the tab is looked at again', () => {
      const events = sentBy();
      reportPageShown('/launches');
      reportPageHidden();
      reportPageShown('/launches');
      jest.advanceTimersByTime(2000);
      expect(events().map((event) => event.feature)).toEqual([
        'page.view',
        'page.left',
        'page.view',
      ]);
    });

    it('says nothing when a hidden tab is hidden again', () => {
      const events = sentBy();
      reportPageHidden();
      reportPageHidden();
      jest.advanceTimersByTime(2000);
      expect(events()).toEqual([]);
    });
  });
});
