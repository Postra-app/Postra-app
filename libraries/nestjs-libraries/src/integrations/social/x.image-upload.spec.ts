jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
const stored = jest.fn();
jest.mock('@gitroom/helpers/utils/read.or.fetch', () => ({ readOrFetch: () => stored() }));

import sharp from 'sharp';
import { XProvider } from './x.provider';

// Every photo went to X as a GIF: 256 colours of it, stretched to 1000 px.
const upload = async (path: string, file: Buffer) => {
  stored.mockResolvedValue(file);
  const uploadMedia = jest.fn(async (_: Buffer, __: { media_type: string }) => 'm-1');
  await (new XProvider() as any).uploadMedia({ v2: { uploadMedia } }, [{ id: 'p1', media: [{ path }] }]);
  const [sent, { media_type }] = uploadMedia.mock.calls[0];
  return { sent, media_type, is: await sharp(sent, { animated: true }).metadata() };
};

const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#336699' } });

describe('X image upload', () => {
  it.each(['jpeg', 'png', 'webp'] as const)('a %s goes out as it is stored', async (format) => {
    const file = await picture(943, 2048).toFormat(format).toBuffer();
    const { sent, media_type, is } = await upload(`https://cdn.example.com/a.${format}`, file);
    expect(sent.equals(file)).toBe(true);
    expect(media_type).toBe(`image/${format}`);
    expect(is).toMatchObject({ format, width: 943, height: 2048 });
  });

  it('a wide GIF is made narrower and stays animated, a small one is not stretched', async () => {
    const animated = async (width: number) => {
      const frames = await Promise.all(
        ['#ff0000', '#00ff00'].map((background) =>
          sharp({ create: { width, height: 60, channels: 3, background } }).png().toBuffer()
        )
      );
      return sharp(frames, { join: { animated: true } }).gif().toBuffer();
    };
    const wide = await upload('https://cdn.example.com/a.gif', await animated(1600));
    expect(wide.is).toMatchObject({ format: 'gif', width: 1000, pages: 2 });
    const small = await upload('https://cdn.example.com/a.gif', await animated(200));
    expect(small.is).toMatchObject({ format: 'gif', width: 200, pages: 2 });
  });
});
