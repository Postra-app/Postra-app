import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// A release replaces the servers while people have the app open. A tab
// loaded from the earlier build asked the new server for that build's
// scripts and got 404 (a paying customer saw the error screen, 2026-12-23).
// Every build now writes its static files to one bucket at start, and nginx
// asks the backend for a file Next.js does not have.

const root = join(__dirname, '..', '..', '..', '..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { pushStatic, listFiles, CACHE_CONTROL } = require(join(
  root,
  'var/docker/static-store.cjs'
));

const build = () => {
  const dir = mkdtempSync(join(tmpdir(), 'static-store-'));
  mkdirSync(join(dir, 'chunks', 'app'), { recursive: true });
  mkdirSync(join(dir, 'media'));
  mkdirSync(join(dir, 'BUILDID'));
  writeFileSync(join(dir, 'chunks', 'a.js'), 'a');
  writeFileSync(join(dir, 'chunks', 'app', 'b.js'), 'b');
  writeFileSync(join(dir, 'media', 'font.woff2'), 'f');
  writeFileSync(join(dir, 'BUILDID', '_buildManifest.js'), 'm');
  return dir;
};

describe('storing the static files of the build when the container starts', () => {
  it('writes every file under the path the browser asks for', async () => {
    const dir = build();
    const put = jest.fn(async () => undefined);
    const result = await pushStatic({
      dir,
      bucket: 'bucket',
      put,
      log: () => undefined,
    });
    expect(result).toEqual({ written: 4, failed: 0 });
    expect(put.mock.calls.map((c: any[]) => c[0]).sort()).toEqual([
      'BUILDID/_buildManifest.js',
      'chunks/a.js',
      'chunks/app/b.js',
      'media/font.woff2',
    ]);
    expect(await listFiles(dir)).toHaveLength(4);
    const body = put.mock.calls.find(
      (c: any[]) => c[0] === 'chunks/a.js'
    ) as any[];
    expect(body[1].toString()).toBe('a');
  });

  it('writes nothing where no bucket is set', async () => {
    const put = jest.fn();
    const lines: string[] = [];
    const result = await pushStatic({
      dir: build(),
      bucket: '',
      put,
      log: (l: string) => lines.push(l),
    });
    expect(result).toEqual({ written: 0, failed: 0 });
    expect(put).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('no bucket set');
  });

  it('says so and goes on when the bucket refuses a file', async () => {
    const lines: string[] = [];
    const put = jest.fn(async (key: string) => {
      if (key === 'chunks/a.js')
        throw Object.assign(new Error('denied'), { name: 'AccessDenied' });
    });
    const result = await pushStatic({
      dir: build(),
      bucket: 'bucket',
      put,
      log: (l: string) => lines.push(l),
    });
    expect(result).toEqual({ written: 3, failed: 1 });
    expect(lines.join('\n')).toContain(
      'FAILED: 1 of 4 files not written (AccessDenied)'
    );
  });

  it('tells browsers the files never change, as Next.js does', () => {
    expect(CACHE_CONTROL).toBe('public, max-age=31536000, immutable');
  });

  it('runs before the apps start, so the first page already has its files in the bucket', () => {
    const start = readFileSync(join(root, 'var/docker/start.sh'), 'utf8');
    const push = start.indexOf('\npnpm run static-store\n');
    expect(push).toBeGreaterThan(-1);
    expect(push).toBeLessThan(start.indexOf('pnpm run pm2-start'));
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(pkg.scripts['static-store']).toBe(
      'dotenv-cli -e .env -- node var/docker/static-store.cjs'
    );
  });
});

describe('var/docker/nginx.conf: a static file Next.js does not have', () => {
  const conf = readFileSync(join(root, 'var/docker/nginx.conf'), 'utf8');
  const block = (location: string) => {
    const start = conf.indexOf(`location ${location} {`);
    expect(start).toBeGreaterThan(-1);
    return conf.slice(start, conf.indexOf('}', start));
  };

  it('is asked of the backend instead of answered with the 404 of Next.js', () => {
    const next = block('/_next/static/');
    expect(next).toContain('proxy_pass http://127.0.0.1:4200/_next/static/;');
    expect(next).toContain('proxy_intercept_errors on;');
    expect(next).toContain('error_page 404 = /__static_store$uri;');
  });

  it('reaches the backend only from inside nginx', () => {
    const store = block('/__static_store/');
    expect(store).toContain('internal;');
    expect(store).toContain('proxy_pass http://127.0.0.1:3000/static-store/;');
  });

  it('comes before the catch-all location', () => {
    expect(conf.indexOf('location /_next/static/ {')).toBeLessThan(
      conf.indexOf('location / {')
    );
  });
});
