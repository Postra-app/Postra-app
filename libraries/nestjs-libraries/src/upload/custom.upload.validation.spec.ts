import { CustomFileValidationPipe } from './custom.upload.validation';

// Upstream PR #1860: a film taken before its export finished has the right
// first bytes, so it was stored, and failed only when a post went out. The
// upload pipe serves the web's upload-simple and the public API /upload.
describe('upload of a film without its index', () => {
  const pipe = new CustomFileValidationPipe();
  const ftyp = Buffer.from(
    '000000206674797069736f6d0000020069736f6d69736f32617663316d703431',
    'hex'
  );
  const box = (type: string, size: number) => {
    const bytes = Buffer.alloc(size);
    bytes.writeUInt32BE(size, 0);
    bytes.write(type, 4, 'latin1');
    return bytes;
  };
  const file = (buffer: Buffer) => ({
    fieldname: 'file',
    originalname: 'clip.mp4',
    mimetype: 'video/mp4',
    buffer,
    size: buffer.length,
  });

  it('a whole film is stored as it came', async () => {
    const whole = Buffer.concat([ftyp, box('mdat', 400), box('moov', 120)]);
    const out = await pipe.transform(file(whole));
    expect(out).toMatchObject({ mimetype: 'video/mp4', originalname: 'clip.mp4' });
    expect(out.buffer.equals(whole)).toBe(true);
  });

  it('a film without its index is refused with the reason', async () => {
    const cut = Buffer.concat([ftyp, box('mdat', 400)]);
    await expect(pipe.transform(file(cut))).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/not complete/),
    });
  });
});
