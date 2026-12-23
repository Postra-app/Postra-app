import { isCompleteMp4, mp4HasMoov } from './mp4.complete';

const box = (type: string, size: number, declared = size) => {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt32BE(declared, 0);
  bytes.write(type, 4, 'latin1');
  return bytes;
};
const bigBox = (type: string, size: number, declared = size) => {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt32BE(1, 0);
  bytes.write(type, 4, 'latin1');
  bytes.writeBigUInt64BE(BigInt(declared), 8);
  return bytes;
};
const file = (...boxes: Buffer[]) => Buffer.concat(boxes);

describe('is this MP4 a whole film', () => {
  it('yes: the index after the pictures, as a camera writes it', async () => {
    expect(await isCompleteMp4(file(box('ftyp', 32), box('mdat', 500), box('moov', 120)))).toBe(true);
  });

  it('yes: the index first, as an export for the web writes it', async () => {
    expect(
      await isCompleteMp4(file(box('ftyp', 32), box('moov', 120), box('free', 8), box('mdat', 500)))
    ).toBe(true);
  });

  it('yes: pictures in a box with a 64-bit size', async () => {
    expect(await isCompleteMp4(file(box('ftyp', 32), bigBox('mdat', 500), box('moov', 120)))).toBe(true);
  });

  it('yes: an index that runs to the end of the file', async () => {
    expect(await isCompleteMp4(file(box('ftyp', 32), box('mdat', 500), box('moov', 120, 0)))).toBe(true);
  });

  // What an upload taken before the export finished looks like.
  it('no: pictures and no index', async () => {
    expect(await isCompleteMp4(file(box('ftyp', 32), box('mdat', 500)))).toBe(false);
    // the encoder had not yet written how long the pictures are
    expect(await isCompleteMp4(file(box('ftyp', 32), box('mdat', 500, 0)))).toBe(false);
    // or wrote a length the file never reached
    expect(await isCompleteMp4(file(box('ftyp', 32), box('mdat', 500, 90_000)))).toBe(false);
  });

  // A copy or a download that stopped half way: the index is there, written
  // first, and the pictures end before the length written for them.
  it('no: the index first and the pictures cut short', async () => {
    expect(await isCompleteMp4(file(box('ftyp', 32), box('moov', 120), box('mdat', 500, 90_000)))).toBe(false);
    expect(
      await isCompleteMp4(file(box('ftyp', 32), box('moov', 120), box('free', 8), bigBox('mdat', 500, 90_000)))
    ).toBe(false);
  });

  it('yes: a whole film with a few stray bytes after it', async () => {
    const whole = file(box('ftyp', 32), box('moov', 120), box('mdat', 500));
    expect(await isCompleteMp4(file(whole, Buffer.from([0, 0, 0])))).toBe(true);
    expect(await isCompleteMp4(file(whole, Buffer.from([0, 0, 0, 3, 1, 2, 3, 4, 5, 6])))).toBe(true);
    expect(await isCompleteMp4(file(whole, box('junk', 40, 9_000)))).toBe(true);
  });

  it('no: an index cut short', async () => {
    expect(await isCompleteMp4(file(box('ftyp', 32), box('mdat', 500), box('moov', 60, 120)))).toBe(false);
  });

  it('no: sizes that cannot be', async () => {
    expect(await isCompleteMp4(file(box('ftyp', 32), box('mdat', 500, 4)))).toBe(false);
    expect(await isCompleteMp4(file(box('ftyp', 32), bigBox('mdat', 500, 8)))).toBe(false);
    expect(await isCompleteMp4(file(box('ftyp', 32), bigBox('mdat', 500, 2 ** 60)))).toBe(false);
    expect(await isCompleteMp4(Buffer.alloc(0))).toBe(false);
    expect(await isCompleteMp4(Buffer.from('ftyp'))).toBe(false);
  });

  it('reads sixteen bytes a box, never the pictures: a 1 GB film is a few short reads', async () => {
    const total = 1024 ** 3;
    const layout: [number, Buffer][] = [
      [0, box('ftyp', 32).subarray(0, 16)],
      [32, bigBox('mdat', 16, total - 32 - 4096)],
      [total - 4096, box('moov', 16, 4096)],
    ];
    const asked: [number, number][] = [];
    const found = await mp4HasMoov(async (start, length) => {
      asked.push([start, length]);
      return layout.find(([at]) => at === start)?.[1] ?? new Uint8Array(0);
    }, total);
    expect(found).toBe(true);
    expect(asked).toEqual([
      [0, 16],
      [32, 16],
      [total - 4096, 16],
    ]);
  });

  it('gives up counting after 64 boxes and lets the file through', async () => {
    const many = Array.from({ length: 80 }, () => box('free', 8));
    expect(await isCompleteMp4(file(box('ftyp', 32), ...many))).toBe(true);
  });
});
