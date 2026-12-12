import { register } from 'prom-client';
import {
  POSTS_OVERDUE_AFTER_MS,
  POSTS_OVERDUE_METRIC,
  POSTS_OVERDUE_REFRESH_MS,
  registerPostsOverdueGauge,
} from './posts.overdue.metric';

// A post that waits in the queue past its time raises no error anywhere;
// this gauge is what the Grafana rule "Posts not published on time" reads.
describe('overdue posts gauge', () => {
  afterEach(() => register.removeSingleMetric(POSTS_OVERDUE_METRIC));

  const value = async () =>
    (await register.getSingleMetric(POSTS_OVERDUE_METRIC)!.get()).values[0]?.value;

  it('counts the posts due more than 15 minutes ago', async () => {
    const now = Date.UTC(2026, 11, 12, 10, 20, 0);
    const count = jest.fn(async () => 5);
    registerPostsOverdueGauge(count, () => now);

    expect(await value()).toBe(5);
    expect(count).toHaveBeenCalledWith(new Date(now - POSTS_OVERDUE_AFTER_MS));
  });

  it('asks the database at most once per refresh window', async () => {
    let now = 0;
    let waiting = 2;
    const count = jest.fn(async () => waiting);
    registerPostsOverdueGauge(count, () => now);

    expect(await value()).toBe(2);
    waiting = 0;
    now += POSTS_OVERDUE_REFRESH_MS - 1;
    expect(await value()).toBe(2);
    now += 1;
    expect(await value()).toBe(0);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it('keeps the last value when the database does not answer', async () => {
    let now = 0;
    let fail = false;
    registerPostsOverdueGauge(async () => {
      if (fail) throw new Error('connection refused');
      return 3;
    }, () => now);

    expect(await value()).toBe(3);
    fail = true;
    now += POSTS_OVERDUE_REFRESH_MS;
    expect(await value()).toBe(3);
  });
});
