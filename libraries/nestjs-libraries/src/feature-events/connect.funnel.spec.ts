import {
  buildConnectFunnel,
  FunnelEvent,
} from '@gitroom/nestjs-libraries/feature-events/connect.funnel';

const T0 = Date.parse('2026-12-21T19:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000);
const event = (
  minutes: number,
  feature: string,
  extra: Partial<FunnelEvent> = {}
): FunnelEvent => ({
  createdAt: at(minutes),
  feature,
  outcome: 'ok',
  client: 'web',
  organizationId: 'org-1',
  browser: 'ios:safari',
  ...extra,
});
const later = at(600);

describe('buildConnectFunnel', () => {
  it('follows one channel through every step to ready', () => {
    const { attempts, summary } = buildConnectFunnel(
      [
        event(0, 'channels.add.open'),
        event(1, 'channels.connect.start', { provider: 'facebook' }),
        event(2, 'channels.connect.return', { provider: 'facebook' }),
        event(2, 'channels.connect', { provider: 'facebook', code: 'PAGE_CHOICE' }),
        event(3, 'channels.connect.page'),
      ],
      later
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      provider: 'facebook',
      step: 6,
      status: 'ready',
      stop: null,
      startedAt: at(0),
      lastAt: at(3),
    });
    expect(summary).toMatchObject({ opened: 1, picked: 1, returned: 1, ready: 1 });
  });

  it('says who opened Add channel and picked nothing', () => {
    const { attempts, summary } = buildConnectFunnel(
      [event(0, 'channels.add.open'), event(4, 'channels.add.open')],
      later
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ step: 1, status: 'stopped', stop: 'picked_nothing' });
    expect(summary.stops.picked_nothing).toBe(1);
  });

  it('says who went to the platform and never came back', () => {
    const { attempts } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', {
          provider: 'instagram',
          browser: 'ios:in-app-instagram',
        }),
      ],
      later
    );
    expect(attempts[0]).toMatchObject({
      provider: 'instagram',
      browser: 'ios:in-app-instagram',
      step: 2,
      status: 'stopped',
      stop: 'left_at_platform',
    });
  });

  it('keeps an attempt open while the customer may still be signing in', () => {
    const { attempts, summary } = buildConnectFunnel(
      [event(0, 'channels.connect.start', { provider: 'tiktok' })],
      at(10)
    );
    expect(attempts[0]).toMatchObject({ step: 2, status: 'in_progress', stop: null });
    expect(summary.inProgress).toBe(1);
  });

  it('says who pressed Cancel on the platform', () => {
    const { attempts } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', { provider: 'linkedin' }),
        event(1, 'channels.connect.return', {
          provider: 'linkedin',
          outcome: 'rejected',
          code: 'access_denied',
        }),
      ],
      later
    );
    expect(attempts[0]).toMatchObject({
      step: 3,
      status: 'stopped',
      stop: 'declined_at_platform',
      code: 'access_denied',
    });
  });

  it('says whose code was refused, with the code', () => {
    const { attempts } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', { provider: 'youtube' }),
        event(1, 'channels.connect.return', { provider: 'youtube' }),
        event(1, 'channels.connect', {
          provider: 'youtube',
          outcome: 'rejected',
          code: 'HTTP_409',
        }),
      ],
      later
    );
    expect(attempts[0]).toMatchObject({
      step: 4,
      status: 'stopped',
      stop: 'exchange_refused',
      code: 'HTTP_409',
    });
  });

  it('says who connected and never picked a page', () => {
    const { attempts } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', { provider: 'linkedin-page' }),
        event(1, 'channels.connect.return', { provider: 'linkedin-page' }),
        event(1, 'channels.connect', { provider: 'linkedin-page', code: 'PAGE_CHOICE' }),
      ],
      later
    );
    expect(attempts[0]).toMatchObject({ step: 5, status: 'stopped', stop: 'page_not_picked' });
  });

  it('counts the phone app sign-in, which has no return step', () => {
    const { attempts } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', {
          provider: 'facebook',
          client: 'mobile',
          browser: 'android:app',
        }),
        event(1, 'channels.connect', {
          provider: 'facebook',
          client: 'mobile',
          browser: 'android:app',
        }),
      ],
      later
    );
    expect(attempts[0]).toMatchObject({ client: 'mobile', step: 6, status: 'ready' });
  });

  it('keeps a second try of the same platform apart from the first', () => {
    const { attempts, summary } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', { provider: 'tiktok' }),
        event(50, 'channels.connect.start', { provider: 'tiktok' }),
        event(51, 'channels.connect.return', { provider: 'tiktok' }),
        event(51, 'channels.connect', { provider: 'tiktok' }),
      ],
      later
    );
    expect(attempts.map((a) => a.status)).toEqual(['ready', 'stopped']);
    expect(attempts[1].stop).toBe('left_at_platform');
    expect(summary).toMatchObject({ picked: 2, ready: 1 });
  });

  // Two tries at one platform, and the first one comes back first: without
  // the flow, its return and its channel went to the second try.
  it('gives each step to its own attempt when two run at once', () => {
    const { attempts } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', { provider: 'tiktok', flow: 'f1', browser: 'ios:in-app-tiktok' }),
        event(1, 'channels.connect.start', { provider: 'tiktok', flow: 'f2' }),
        event(2, 'channels.connect.return', { provider: 'tiktok', flow: 'f1', browser: 'ios:in-app-tiktok' }),
        event(2, 'channels.connect', { provider: 'tiktok', flow: 'f1' }),
        // A reload of the finished attempt's page changes nothing.
        event(3, 'channels.connect.return', { provider: 'tiktok', flow: 'f1' }),
      ],
      later
    );
    const first = attempts.find((a) => a.startedAt.getTime() === at(0).getTime());
    const second = attempts.find((a) => a.startedAt.getTime() === at(1).getTime());
    expect(first).toMatchObject({ status: 'ready', browser: 'ios:in-app-tiktok' });
    expect(second).toMatchObject({ step: 2, stop: 'left_at_platform', browser: 'ios:safari' });
  });

  it('keeps accounts apart and counts returns it cannot match', () => {
    const { attempts, summary } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', { provider: 'x' }),
        event(0, 'channels.connect.start', { provider: 'x', organizationId: 'org-2' }),
        event(1, 'channels.connect.return', { provider: 'x', organizationId: 'org-2' }),
        event(1, 'channels.connect', { provider: 'x', organizationId: 'org-2' }),
        event(2, 'channels.connect.return', {
          provider: 'youtube',
          organizationId: null,
          outcome: 'rejected',
          code: 'NO_STATE',
        }),
        // Not a step of the funnel.
        event(3, 'channels.list'),
      ],
      later
    );
    expect(attempts).toHaveLength(2);
    expect(attempts.find((a) => a.organizationId === 'org-1')?.stop).toBe('left_at_platform');
    expect(attempts.find((a) => a.organizationId === 'org-2')?.status).toBe('ready');
    expect(summary.unmatched).toBe(1);
  });

  it('says when we refused before the platform', () => {
    const { attempts } = buildConnectFunnel(
      [
        event(0, 'channels.connect.start', {
          provider: 'facebook',
          outcome: 'rejected',
          code: 'HTTP_402',
        }),
      ],
      later
    );
    expect(attempts[0]).toMatchObject({
      step: 2,
      status: 'stopped',
      stop: 'start_refused',
      code: 'HTTP_402',
    });
  });
});
