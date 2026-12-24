import { Readable } from 'stream';
import { StaticStore, staticContentType, staticStoreKey } from './static.store';

// A tab opened before a release asks the new server for the scripts of the
// earlier build. The backend reads them from the bucket every build writes
// its static files to.

const missing = () =>
  Object.assign(new Error('The specified key does not exist.'), {
    name: 'NoSuchKey',
    $metadata: { httpStatusCode: 404 },
  });

describe('staticStoreKey', () => {
  it('maps a static file of a build to its key in the bucket', () => {
    expect(staticStoreKey('_next/static/chunks/2tx15c1xvx-yj.js')).toBe(
      'chunks/2tx15c1xvx-yj.js'
    );
    expect(staticStoreKey('_next/static/media/font.p.a1b2.woff2')).toBe(
      'media/font.p.a1b2.woff2'
    );
    expect(
      staticStoreKey('_next/static/6VDGWnq_jMLt36dTov14O/_buildManifest.js')
    ).toBe('6VDGWnq_jMLt36dTov14O/_buildManifest.js');
    expect(staticStoreKey('_next/static/chunks/app/%5Bid%5D/page-1.js')).toBe(
      'chunks/app/[id]/page-1.js'
    );
  });

  it.each([
    '',
    'chunks/a.js',
    '_next/image/a.js',
    '_next/static/',
    '_next/static/../secret',
    '_next/static/chunks/%2e%2e/%2e%2e/secret',
    '_next/static/chunks//a.js',
    '_next/static/chunks/a b.js',
    '_next/static/chunks/a.js%00',
    '_next/static/chunks/%E0%A4%A.js',
    `_next/static/chunks/${'a'.repeat(600)}.js`,
  ])('refuses %j', (path) => {
    expect(staticStoreKey(path)).toBeNull();
  });
});

describe('staticContentType', () => {
  it('goes by the name of the file', () => {
    expect(staticContentType('chunks/a.js')).toBe(
      'application/javascript; charset=UTF-8'
    );
    expect(staticContentType('chunks/a.css')).toBe('text/css; charset=UTF-8');
    expect(staticContentType('media/a.woff2')).toBe('font/woff2');
    expect(staticContentType('media/a.unknown')).toBe(
      'application/octet-stream'
    );
  });
});

describe('StaticStore', () => {
  it('reads the file from the bucket', async () => {
    const send = jest.fn(async () => ({
      Body: Readable.from(['x']),
      ContentLength: 1,
    }));
    const store = new StaticStore('bucket', 'eu-west-2', { send } as any);
    const file = await store.read('chunks/a.js');
    expect(file?.length).toBe(1);
    expect((send.mock.calls[0] as any)[0].input).toEqual({
      Bucket: 'bucket',
      Key: 'chunks/a.js',
    });
  });

  it('has nothing without a bucket and asks nobody', async () => {
    const send = jest.fn();
    const store = new StaticStore('', 'eu-west-2', { send } as any);
    expect(await store.read('chunks/a.js')).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('remembers a missing file for half a minute, then asks again', async () => {
    let now = 1_000_000;
    const send = jest.fn(async () => {
      throw missing();
    });
    const store = new StaticStore(
      'bucket',
      'eu-west-2',
      { send } as any,
      () => now
    );
    expect(await store.read('chunks/gone.js')).toBeNull();
    expect(await store.read('chunks/gone.js')).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    now += 31_000;
    expect(await store.read('chunks/gone.js')).toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('treats a bucket that does not answer as a missing file, and asks again next time', async () => {
    const send = jest
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('socket hang up'), { name: 'TimeoutError' })
      )
      .mockResolvedValueOnce({ Body: Readable.from(['x']), ContentLength: 1 });
    const store = new StaticStore('bucket', 'eu-west-2', { send } as any);
    expect(await store.read('chunks/a.js')).toBeNull();
    expect(await store.read('chunks/a.js')).not.toBeNull();
  });
});
