jest.mock('@uppy/xhr-upload', () => ({}));
jest.mock('@uppy/transloadit', () => ({}));
jest.mock('@uppy/core', () => ({ BasePlugin: class {} }));

import { getUppyUploadPlugin } from './uppy.upload';
import { slots, uploadInParts, UploadStepError } from './upload.in.parts';

const MB = 1024 * 1024;
const reply = (status: number, body: unknown) => async () => ({
  ok: status < 400,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

// Our fetch wrapper does not throw on HTTP errors, so a 500 from
// /media/complete-multipart-upload became a "successful" file without `saved`,
// and the composer crashed reading `.path` of undefined (upstream 22f266aa).
describe('a step of the upload', () => {
  const request = (fetch: any) =>
    (getUppyUploadPlugin('s3', fetch, '').options as any).request;

  it('fails when the backend answers with an error, with its message and status', async () => {
    await expect(
      request(reply(500, { message: 'Internal server error' }))('sign-part', {})
    ).rejects.toMatchObject({ message: 'Internal server error', status: 500 });
  });

  it('returns the body when it worked', async () => {
    const saved = { saved: { id: 'm1', path: 'https://cdn/x.png' } };
    await expect(
      request(reply(201, saved))('complete-multipart-upload', {})
    ).resolves.toEqual(saved);
  });
});

describe('a file sent in parts', () => {
  const file = (bytes: number) =>
    ({
      size: bytes,
      slice: (from: number, to: number) => ({ size: Math.min(to, bytes) - from }),
    }) as unknown as Blob;
  const steps = (over = {}) => ({
    start: jest.fn(async () => ({ uploadId: 'u', key: 'k.mp4' })),
    sign: jest.fn(async ({ partNumber }: any) => ({ url: `part-${partNumber}` })),
    put: jest.fn(async (url: string, body: Blob, progress: any) => {
      progress(body.size);
      return `etag-${url}`;
    }),
    finish: jest.fn(async () => ({ saved: { id: 'm1' } })),
    abort: jest.fn(async () => undefined),
    ...over,
  });
  const run = (bytes: number, s: any, over = {}) =>
    uploadInParts(file(bytes), s, {
      signal: new AbortController().signal,
      onProgress: () => undefined,
      slot: slots(6),
      retryDelays: [0, 0, 0],
      ...over,
    });

  it('signs every part for its exact length and puts them together in order', async () => {
    const s = steps();
    const progress: number[] = [];
    const done = await run(12 * MB, s, { onProgress: (n: number) => progress.push(n) });
    expect(done).toEqual({ saved: { id: 'm1' } });
    expect(s.sign.mock.calls.map(([p]) => p.size)).toEqual([5 * MB, 5 * MB, 2 * MB]);
    expect(s.finish).toHaveBeenCalledWith({
      uploadId: 'u',
      key: 'k.mp4',
      parts: [1, 2, 3].map((n) => ({ PartNumber: n, ETag: `etag-part-${n}` })),
    });
    expect(progress[progress.length - 1]).toBe(12 * MB);
    expect(s.abort).not.toHaveBeenCalled();
  });

  it('a busy storage or a lost connection: the part is signed and sent again', async () => {
    const answers = [new UploadStepError('busy', 503), new UploadStepError('gone', 0)];
    const s = steps();
    s.put.mockImplementation(async (url: string) => {
      const refusal = url === 'part-2' ? answers.shift() : undefined;
      if (refusal) throw refusal;
      return 'etag';
    });
    await run(12 * MB, s);
    expect(s.sign.mock.calls.filter(([p]) => p.partNumber === 2)).toHaveLength(3);
    expect(s.finish).toHaveBeenCalledTimes(1);
  });

  it('a refusal by our server is not repeated, and the parts already sent are thrown away', async () => {
    const s = steps({
      sign: jest.fn(async () => {
        throw new UploadStepError('The part does not fit', 400);
      }),
    });
    await expect(run(4 * MB, s)).rejects.toThrow('The part does not fit');
    expect(s.sign).toHaveBeenCalledTimes(1);
    expect(s.abort).toHaveBeenCalledWith({ uploadId: 'u', key: 'k.mp4' });
  });

  it('gives up after the last delay', async () => {
    const s = steps({
      put: jest.fn(async () => {
        throw new UploadStepError('busy', 503);
      }),
    });
    await expect(run(4 * MB, s)).rejects.toThrow('busy');
    expect(s.put).toHaveBeenCalledTimes(4);
    expect(s.finish).not.toHaveBeenCalled();
  });

  it('never asks twice to put the file together: the first answer may only be lost', async () => {
    const s = steps({
      finish: jest.fn(async () => {
        throw new Error('Failed to fetch');
      }),
    });
    await expect(run(4 * MB, s)).rejects.toThrow('Failed to fetch');
    expect(s.finish).toHaveBeenCalledTimes(1);
  });

  it('cancelled: no more parts are sent and the upload is aborted in storage', async () => {
    const cancel = new AbortController();
    const s = steps({
      put: jest.fn(
        (_url: string, _body: Blob, _progress: any, signal: AbortSignal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('stopped')));
            setTimeout(() => cancel.abort(), 0);
          })
      ),
    });
    await expect(
      run(60 * MB, s, { signal: cancel.signal, slot: slots(2) })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.put).toHaveBeenCalledTimes(2);
    expect(s.abort).toHaveBeenCalledTimes(1);
    expect(s.finish).not.toHaveBeenCalled();
  });

  it('cancelled while a part is being signed: the part is not sent and nothing is saved', async () => {
    const cancel = new AbortController();
    const s = steps({
      sign: jest.fn(async () => {
        cancel.abort();
        return { url: 'part-1' };
      }),
    });
    await expect(
      run(4 * MB, s, { signal: cancel.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.put).not.toHaveBeenCalled();
    expect(s.finish).not.toHaveBeenCalled();
    expect(s.abort).toHaveBeenCalledTimes(1);
  });

  it('cancelled as the last part arrives: nothing is saved', async () => {
    const cancel = new AbortController();
    const s = steps({
      put: jest.fn(async () => {
        cancel.abort();
        return 'etag';
      }),
    });
    await expect(
      run(4 * MB, s, { signal: cancel.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.finish).not.toHaveBeenCalled();
  });

  it('a file of 60 GB still fits in 10,000 parts', async () => {
    const s = steps();
    await run(60 * 1024 * MB, s);
    expect(s.sign.mock.calls.length).toBeLessThanOrEqual(10_000);
  });
});
