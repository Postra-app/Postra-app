process.env.S3_BUCKET = 'bucket';
// Presigning happens locally but needs some credentials; CI has none.
process.env.AWS_ACCESS_KEY_ID = process.env.AWS_ACCESS_KEY_ID || 'AKIDTEST';
process.env.AWS_SECRET_ACCESS_KEY = process.env.AWS_SECRET_ACCESS_KEY || 'test-secret';
process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY = 'https://cdn.test';

import {
  CompleteMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import handleS3Upload from './s3.uploader';

// The size declared when a multipart upload starts is the client's word only:
// S3 never sees it and every presigned part takes up to 5 GB. complete has to
// check the size of what was actually assembled.

// An MP4 `ftyp` box is enough for file-type to say video/mp4.
const MP4_HEAD = Buffer.from(
  '000000206674797069736f6d0000020069736f6d69736f32617663316d703431',
  'hex'
);
const JPEG_HEAD = Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex');

// A film of `total` bytes without its pictures: `ftyp`, then `mdat` with a
// 64-bit size, then the index (`moov`) in the last 120 bytes. Without the
// index, `mdat` runs to the end, as in a file taken before its export ended.
const film = (total: number, complete = true): [number, Buffer][] => {
  const mdat = Buffer.alloc(16);
  mdat.writeUInt32BE(1, 0);
  mdat.write('mdat', 4, 'latin1');
  mdat.writeBigUInt64BE(BigInt(total - 32 - (complete ? 120 : 0)), 8);
  const moov = Buffer.alloc(8);
  moov.writeUInt32BE(120, 0);
  moov.write('moov', 4, 'latin1');
  return [
    [0, MP4_HEAD],
    [32, mdat],
    ...(complete ? ([[total - 120, moov]] as [number, Buffer][]) : []),
  ];
};
const picture = (): [number, Buffer][] => [[0, JPEG_HEAD]];

// The bytes S3 would give for a Range, cut from the layout above.
const slice = (layout: [number, Buffer][], total: number, range: string) => {
  const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range)!.map(Number);
  const end = Math.min(to, total - 1);
  const bytes = Buffer.alloc(Math.max(0, end - from + 1));
  for (const [at, piece] of layout) {
    if (at <= end && at + piece.length > from) {
      piece.copy(bytes, Math.max(0, at - from), Math.max(0, from - at));
    }
  }
  return { bytes, contentRange: `bytes ${from}-${end}/${total}` };
};

const run = async (key: string, layout: [number, Buffer][], total: number) => {
  const sent: any[] = [];
  jest.spyOn(S3Client.prototype, 'send').mockImplementation(async (cmd: any) => {
    sent.push(cmd);
    if (cmd instanceof CompleteMultipartUploadCommand) return { Location: 'x' };
    if (cmd instanceof GetObjectCommand) {
      const { bytes, contentRange } = slice(layout, total, cmd.input.Range!);
      return {
        ContentRange: contentRange,
        Body: (async function* () {
          yield bytes;
        })(),
      };
    }
    return {};
  });
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  const req: any = { body: { key, uploadId: 'u1', parts: [{ ETag: 'e', PartNumber: 1 }] } };
  const out = await handleS3Upload('complete-multipart-upload', req, res);
  return {
    out,
    res,
    deleted: sent.some((c) => c instanceof DeleteObjectCommand),
    reads: sent.filter((c) => c instanceof GetObjectCommand).length,
  };
};

describe('S3 multipart complete', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps a video within the limit and returns its CDN address and real size', async () => {
    const { out, res, deleted } = await run('2026/10/04/a.mp4', film(200 * 1024 * 1024), 200 * 1024 * 1024);
    expect(res.status).not.toHaveBeenCalled();
    expect(deleted).toBe(false);
    expect((out as any).Location).toBe('https://cdn.test/2026/10/04/a.mp4');
    // The media storage counts the assembled size, not the declared one.
    expect((out as any).size).toBe(200 * 1024 * 1024);
  });

  it('keeps a video of exactly 1 GB', async () => {
    const { res, deleted } = await run('2026/10/04/e.mp4', film(1024 ** 3), 1024 ** 3);
    expect(res.status).not.toHaveBeenCalled();
    expect(deleted).toBe(false);
  });

  // 1 GB, as upload-simple and the web and phone uploaders (was 4 GB).
  it('deletes a video assembled past 1 GB whatever size was declared', async () => {
    const { res, deleted } = await run('2026/10/04/b.mp4', film(1024 ** 3 + 1), 1024 ** 3 + 1);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toMatch(/exceeds the maximum allowed size/);
    expect(deleted).toBe(true);
  });

  // Upstream PR #1860: the first bytes say MP4, and nothing can play it.
  it('deletes a video uploaded before its export finished, and says why', async () => {
    const total = 200 * 1024 * 1024;
    const { res, deleted } = await run('2026/12/23/f.mp4', film(total, false), total);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toMatch(/not complete/);
    expect(deleted).toBe(true);
  });

  it('finds the index of a 1 GB film in three more short reads', async () => {
    const { reads } = await run('2026/12/23/g.mp4', film(1024 ** 3), 1024 ** 3);
    // one for the type and the size, then `ftyp`, `mdat`, `moov`
    expect(reads).toBe(4);
  });

  it('does not look for an index in a picture', async () => {
    const { res, reads } = await run('2026/12/23/h.jpg', picture(), 1024 * 1024);
    expect(res.status).not.toHaveBeenCalled();
    expect(reads).toBe(1);
  });

  it('deletes an image assembled past 10 MB', async () => {
    const { res, deleted } = await run('2026/10/04/c.jpg', picture(), 11 * 1024 * 1024);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(deleted).toBe(true);
  });
});

describe('S3 multipart create', () => {
  afterEach(() => jest.restoreAllMocks());

  it('refuses a video declared past 1 GB before S3 is asked', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const req: any = { body: { file: { name: 'long.mp4', type: 'video/mp4', size: 1024 ** 3 + 1 } } };
    await handleS3Upload('create-multipart-upload', req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('S3 multipart signing', () => {
  afterEach(() => jest.restoreAllMocks());
  const res = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() } as any);

  it('refuses to start without a declared size', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
    const r = res();
    await handleS3Upload('create-multipart-upload', { body: { file: { name: 'a.mp4' } } } as any, r);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(send).not.toHaveBeenCalled();
  });

  it('signs a part for its exact length, so S3 refuses any other body', async () => {
    const r = res();
    await handleS3Upload(
      'sign-part',
      { body: { key: '2026/11/05/a.mp4', uploadId: 'u1', partNumber: 2, size: 10485760 } } as any,
      r
    );
    const url = new URL(r.json.mock.calls[0][0].url);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-length');
    expect(url.searchParams.get('partNumber')).toBe('2');
  });
});
