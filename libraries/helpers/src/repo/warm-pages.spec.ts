import { readFileSync } from 'fs';
import { join } from 'path';

// The first open of the calendar on a new instance took 4-5 s,
// almost all of it Next.js loading the page's client components on the
// first render. The container renders the busiest pages once at start.

const root = join(__dirname, '..', '..', '..', '..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { warmPages, PAGES } = require(join(root, 'var/docker/warm-pages.cjs'));

const response = (status: number) => ({ status, arrayBuffer: async () => new ArrayBuffer(0) });

describe('warming the pages when the container starts', () => {
  it('waits for the frontend, then renders the calendar, agents and Studio signed in', async () => {
    let up = false;
    const calls: Array<{ url: string; init: any }> = [];
    const fetchImpl = jest.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      if (!up) {
        up = true;
        throw new Error('ECONNREFUSED');
      }
      return response(200);
    });
    const done = await warmPages({ base: 'http://fe', fetchImpl, pauseMs: 0, log: () => undefined });
    expect(PAGES).toEqual(['/launches', '/agents', '/studio']);
    expect(done).toEqual(PAGES);
    const pages = calls.filter((c) => !c.url.endsWith('/auth/login'));
    expect(pages.map((c) => c.url)).toEqual(PAGES.map((p: string) => `http://fe${p}`));
    // Without the header proxy.ts answers with a redirect to sign in, and the
    // page itself is never rendered.
    for (const c of pages) {
      expect(c.init.headers.auth).toBeTruthy();
      expect(c.init.redirect).toBe('manual');
    }
  });

  it('gives up without failing when the frontend never answers', async () => {
    const fetchImpl = jest.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    await expect(
      warmPages({ base: 'http://fe', fetchImpl, waitMs: 5, pauseMs: 1, log: () => undefined })
    ).resolves.toEqual([]);
  });

  it('goes on to the next page when one fails', async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.endsWith('/agents')) throw new Error('timeout');
      return response(200);
    });
    await expect(
      warmPages({ base: 'http://fe', fetchImpl, pauseMs: 0, log: () => undefined })
    ).resolves.toEqual(['/launches', '/studio']);
  });

  it('is started by the container in the background, after the apps', () => {
    const start = readFileSync(join(root, 'var/docker/start.sh'), 'utf8');
    const pm2 = start.indexOf('pnpm run pm2-start');
    const warm = start.indexOf('node /app/var/docker/warm-pages.cjs &');
    expect(pm2).toBeGreaterThan(-1);
    expect(warm).toBeGreaterThan(pm2);
    expect(warm).toBeLessThan(start.indexOf('wait "$logs"'));
  });
});
