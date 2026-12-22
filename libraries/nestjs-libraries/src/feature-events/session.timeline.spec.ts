import {
  buildAccountTimeline,
  buildSessionTimeline,
  screenOf,
  summariseSession,
  TimelineEvent,
} from './session.timeline';

const T0 = new Date('2026-12-22T09:00:00Z').getTime();
const event = (
  secondsIn: number,
  feature: string,
  extra: Partial<TimelineEvent> = {}
): TimelineEvent => ({
  createdAt: new Date(T0 + secondsIn * 1000),
  feature,
  outcome: 'ok',
  client: 'web',
  ...extra,
});

// An account registered, looked at the calendar, opened "Add Channel",
// picked Facebook and never came back. Before this the only way to see it
// was to read the load balancer's log by hand.
describe('the timeline of an account', () => {
  it('turns a screen code back into its address', () => {
    expect(screenOf('_launches')).toBe('/launches');
    expect(screenOf('_p_:x_settings')).toBe('/p/:x/settings');
    expect(screenOf(null)).toBe('/');
  });

  it('tells a visit screen by screen, with how long each was up', () => {
    const [session, ...rest] = buildSessionTimeline([
      event(0, 'page.view', { code: '_billing', browser: 'ios:safari' }),
      event(25, 'billing.trial.start'),
      event(26, 'page.view', { code: '_launches' }),
      event(60, 'channels.add.open'),
      event(66, 'channels.connect.start', { provider: 'facebook' }),
      event(67, 'page.left', { code: '_launches', durationMs: 41_000 }),
    ]);
    expect(rest).toEqual([]);
    expect(session.browser).toBe('ios:safari');
    expect(session.lastScreen).toBe('/launches');
    expect(session.left).toBe(true);
    expect(summariseSession(session)).toBe(
      '/billing 26 s → billing.trial.start → /launches 41 s → channels.add.open → channels.connect.start facebook → left'
    );
  });

  it('orders events itself and keeps a failure visible', () => {
    const [session] = buildSessionTimeline([
      event(30, 'posts.save', { outcome: 'rejected' }),
      event(0, 'page.view', { code: '_launches' }),
    ]);
    expect(summariseSession(session)).toBe(
      '/launches → posts.save (rejected) → (no word that the tab was left)'
    );
    expect(session.left).toBe(false);
  });

  it('cuts two visits apart after half an hour of nothing', () => {
    const sessions = buildSessionTimeline([
      event(0, 'page.view', { code: '_launches' }),
      event(10, 'page.left', { code: '_launches', durationMs: 10_000 }),
      event(10 + 31 * 60, 'page.view', { code: '_settings' }),
    ]);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].steps[0].seconds).toBe(10);
    expect(sessions[1].lastScreen).toBe('/settings');
    // The first visit's screen must not get the length of the gap.
    expect(sessions[1].steps[0].seconds).toBeNull();
  });

  it('sees somebody come back to the tab', () => {
    const [session] = buildSessionTimeline([
      event(0, 'page.view', { code: '_launches' }),
      event(5, 'page.left', { code: '_launches', durationMs: 5000 }),
      event(65, 'page.view', { code: '_launches' }),
    ]);
    expect(session.left).toBe(false);
    expect(summariseSession(session)).toBe(
      '/launches 5 s → left → /launches → (no word that the tab was left)'
    );
  });

  it('writes a repeated step once and shortens a long visit', () => {
    const many = Array.from({ length: 5 }, (_, i) => event(i, 'media.list'));
    const [short] = buildSessionTimeline(many);
    expect(summariseSession(short)).toContain('media.list ×5');

    const long = Array.from({ length: 40 }, (_, i) =>
      event(i, 'page.view', { code: i % 2 ? '_media' : '_launches' })
    );
    const line = summariseSession(buildSessionTimeline(long)[0], 6);
    expect(line).toContain('… 34 more …');
    expect(line.split(' → ').length).toBe(8);
  });

  // Two people of one team at the same time used to come out as one visit
  // with their screens shuffled together and the wrong times.
  it('keeps two people of one account apart', () => {
    const sessions = buildAccountTimeline([
      event(0, 'page.view', { code: '_launches', userId: 'ann' }),
      event(5, 'page.view', { code: '_billing', userId: 'bob' }),
      event(20, 'page.view', { code: '_media', userId: 'ann' }),
      event(30, 'posts.publish'),
      event(60, 'page.left', { code: '_billing', userId: 'bob', durationMs: 55_000 }),
      event(90, 'page.left', { code: '_media', userId: 'ann', durationMs: 70_000 }),
    ]);
    expect(sessions.map((s) => summariseSession(s))).toEqual([
      '/launches 20 s → /media 70 s → left',
      '/billing 55 s → left',
    ]);
  });

  it('keeps the phone app and the browser of one person apart, and what nobody signed in did with the one person there is', () => {
    const sessions = buildAccountTimeline([
      event(0, 'page.view', { code: '_launches', userId: 'ann' }),
      event(10, 'page.view', { code: '_calendar', userId: 'ann', client: 'mobile' }),
      event(15, 'posts.publish'),
      event(40, 'page.left', { code: '_launches', userId: 'ann', durationMs: 40_000 }),
    ]);
    expect(sessions.map((s) => [s.client, summariseSession(s)])).toEqual([
      ['web', '/launches 40 s → posts.publish → left'],
      ['mobile', '/calendar → (no word that the tab was left)'],
    ]);
  });
});
