// Renders the busiest pages once when the container starts.
//
// Next.js loads each page's server entry at start (preloadEntriesOnStart),
// but the server builds of its client components only on the first render, so
// without this the first person to open the calendar waits for them.
//
// A placeholder `auth` header gets past the sign-in redirect in proxy.ts,
// which only checks that the cookie is there; the backend refuses it, so the
// render shows nothing of anybody's. Failures are printed, never fatal: a
// cold page is slow, not broken.

const PAGES = ['/launches', '/agents', '/studio'];

async function warmPages({
  base = 'http://127.0.0.1:4200',
  pages = PAGES,
  fetchImpl = fetch,
  waitMs = 120_000,
  pauseMs = 1000,
  log = (line) => console.log(`[warm-pages] ${line}`),
} = {}) {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      await fetchImpl(`${base}/auth/login`, { signal: AbortSignal.timeout(5000) });
      break;
    } catch {
      if (Date.now() >= until) {
        log('the frontend did not answer, no page warmed');
        return [];
      }
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
  const done = [];
  for (const page of pages) {
    const started = Date.now();
    try {
      const res = await fetchImpl(`${base}${page}`, {
        headers: { auth: 'warm-up' },
        redirect: 'manual',
        signal: AbortSignal.timeout(60_000),
      });
      await res.arrayBuffer();
      done.push(page);
      log(`${page} ${res.status} in ${Date.now() - started} ms`);
    } catch (err) {
      log(`${page} failed: ${(err && err.message) || err}`);
    }
  }
  return done;
}

module.exports = { warmPages, PAGES };

if (require.main === module) {
  warmPages().finally(() => process.exit(0));
}
