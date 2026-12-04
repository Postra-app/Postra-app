import sharp from 'sharp';
import { CustomFileValidationPipe } from './custom.upload.validation';

// AVIF and TIFF were stored as they came and could not go into a
// post. The upload pipe (web upload-simple and the public API /upload) turns
// them into JPEG, or PNG when they have transparency; BMP is refused.
describe('upload of a type a post cannot carry', () => {
  const pipe = new CustomFileValidationPipe();
  const file = (buffer: Buffer, originalname: string) => ({
    fieldname: 'file',
    originalname,
    mimetype: 'application/octet-stream',
    buffer,
    size: buffer.length,
  });
  const picture = (alpha: boolean) =>
    sharp({ create: { width: 40, height: 30, channels: alpha ? 4 : 3, background: alpha ? { r: 51, g: 102, b: 153, alpha: 0.5 } : '#336699' } });

  it('an AVIF photo becomes a JPEG of the same size in pixels', async () => {
    const out = await pipe.transform(file(await picture(false).avif().toBuffer(), 'holiday.avif'));
    expect(out).toMatchObject({ mimetype: 'image/jpeg', originalname: 'holiday.jpg' });
    expect(await sharp(out.buffer).metadata()).toMatchObject({ format: 'jpeg', width: 40, height: 30 });
    expect(out.size).toBe(out.buffer.length);
  });

  it('a TIFF with transparency becomes a PNG and keeps it', async () => {
    const out = await pipe.transform(file(await picture(true).tiff({ compression: 'lzw' }).toBuffer(), 'logo.tiff'));
    expect(out).toMatchObject({ mimetype: 'image/png', originalname: 'logo.png' });
    expect((await sharp(out.buffer).metadata()).hasAlpha).toBe(true);
  });

  it('a PNG passes untouched', async () => {
    const png = await picture(false).png().toBuffer();
    const out = await pipe.transform(file(png, 'a.png'));
    expect(out.buffer).toBe(png);
    expect(out.mimetype).toBe('image/png');
  });

  it('a BMP is refused with the types that work', async () => {
    const bmp = Buffer.from(
      '424d3a0000000000000036000000280000000100000001000000010018000000000004000000130b0000130b00000000000000000000ff000000',
      'hex'
    );
    await expect(pipe.transform(file(bmp, 'old.bmp'))).rejects.toThrow('Upload PNG, JPEG, GIF, WebP, AVIF, TIFF or MP4');
  });
});
