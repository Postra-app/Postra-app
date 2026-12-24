import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Readable } from 'stream';
import { StaticStore } from '@gitroom/nestjs-libraries/static-store/static.store';
import { StaticStoreController } from './static-store.controller';

// During a release a tab loaded from the earlier build asked the new server
// for that build's scripts, got 404 and showed the error screen. nginx now asks this route when Next.js answers 404 for a
// static file. A real HTTP server here, because the route takes the whole
// rest of the path.

const FILES: Record<string, string> = {
  'chunks/old-build.js': 'console.log("old build")',
  'media/font.woff2': 'font',
};

describe('GET /static-store/_next/static/*', () => {
  let app: INestApplication;
  let base: string;
  const read = jest.fn(async (key: string) =>
    key in FILES
      ? { body: Readable.from([FILES[key]]), length: FILES[key].length }
      : null
  );

  beforeAll(async () => {
    const testing = await Test.createTestingModule({
      controllers: [StaticStoreController],
      providers: [{ provide: StaticStore, useValue: { read } }],
    }).compile();
    app = testing.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => read.mockClear());

  it('serves a script of another build as Next.js would', async () => {
    const res = await fetch(
      `${base}/static-store/_next/static/chunks/old-build.js`
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FILES['chunks/old-build.js']);
    expect(res.headers.get('content-type')).toBe(
      'application/javascript; charset=UTF-8'
    );
    expect(res.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable'
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(read).toHaveBeenCalledWith('chunks/old-build.js');
  });

  it('serves a font with its type', async () => {
    const res = await fetch(
      `${base}/static-store/_next/static/media/font.woff2`
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('font/woff2');
  });

  it('answers 404, not to be cached, for a file no build has written', async () => {
    const res = await fetch(
      `${base}/static-store/_next/static/chunks/never-built.js`
    );
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('limits how often one address may ask, since nobody signs in here', () => {
    const limit = (name: string) =>
      Reflect.getMetadata(
        `THROTTLER:${name}default`,
        StaticStoreController.prototype.file
      );
    expect(limit('LIMIT')).toBe(600);
    expect(limit('TTL')).toBe(60_000);
  });

  it.each([
    '/static-store/_next/static/chunks/%2e%2e/%2e%2e/secret',
    '/static-store/uploads/someone.png',
    '/static-store/_next/image/a.js',
  ])('does not look in the bucket for %s', async (path) => {
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });
});
