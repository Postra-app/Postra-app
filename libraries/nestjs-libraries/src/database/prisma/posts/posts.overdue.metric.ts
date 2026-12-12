import { Gauge, register } from 'prom-client';

export const POSTS_OVERDUE_METRIC = 'postra_posts_overdue';

// How long past its time a post may still be on its way out: a long video
// upload keeps a post in the queue for minutes. Past this it is late.
export const POSTS_OVERDUE_AFTER_MS = 15 * 60_000;

// The count is one indexed query; once a minute is the scrape interval.
export const POSTS_OVERDUE_REFRESH_MS = 60_000;

// Posts still waiting in the queue after their time. A post that fails turns
// red and its author is told; a post that only waits says nothing, to them
// or to us (a publish queue no worker reads, for one). The Grafana rule
// "Posts not published on time" reads this gauge. Every process with the
// database registers it; only the backend's is scraped. A failed count keeps
// the last value, so a database blip is not a drop to 0.
export const registerPostsOverdueGauge = (
  count: (before: Date) => Promise<number>,
  now: () => number = Date.now
) => {
  if (register.getSingleMetric(POSTS_OVERDUE_METRIC)) {
    return;
  }
  let measuredAt = -Infinity;
  new Gauge({
    name: POSTS_OVERDUE_METRIC,
    help: 'Posts still in the queue more than 15 minutes after the time they were scheduled for',
    // Every backend worker counts the same rows; /metrics merges the workers.
    aggregator: 'max',
    async collect() {
      const at = now();
      if (at - measuredAt < POSTS_OVERDUE_REFRESH_MS) {
        return;
      }
      try {
        this.set(await count(new Date(at - POSTS_OVERDUE_AFTER_MS)));
        measuredAt = at;
      } catch {
        // keep the last value; try again on the next scrape
      }
    },
  });
};
