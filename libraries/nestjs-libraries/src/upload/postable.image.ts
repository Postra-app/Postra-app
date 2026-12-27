import sharp from 'sharp';

/**
 * The file types a post can carry: what the composer offers, what the posts
 * API accepts (`ValidUrlExtension`) and what every platform takes.
 */
export const POSTABLE_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
]);

/** What an upload accepts: the postable types, and AVIF and TIFF to convert. */
export const UPLOAD_MIME_TYPES = new Set<string>([
  ...POSTABLE_MIME_TYPES,
  'image/avif',
  'image/tiff',
]);

export const UNSUPPORTED_FILE_TYPE =
  'Unsupported file type. Upload PNG, JPEG, GIF, WebP, AVIF, TIFF or MP4.';

/**
 * AVIF and TIFF were stored as they came, and a post with them was refused
 * ("File must have a valid extension: .png, .jpg, .jpeg, .gif, .webp, or
 * .mp4"): the file sat in the library and could not be used. They are turned
 * into JPEG on upload (PNG when the picture has transparency), the first page
 * of a multi-page TIFF. BMP is not taken at all: the image library we ship
 * cannot read it. Anything else passes unchanged.
 */
export const toPostableImage = async (
  buffer: Buffer,
  mime: string,
  ext: string
): Promise<{ buffer: Buffer; mime: string; ext: string }> => {
  if (POSTABLE_MIME_TYPES.has(mime)) return { buffer, mime, ext };
  if (!UPLOAD_MIME_TYPES.has(mime)) throw new Error(UNSUPPORTED_FILE_TYPE);
  const image = sharp(buffer, { limitInputPixels: 50_000_000 }).rotate();
  const { hasAlpha } = await image.metadata();
  return hasAlpha
    ? { buffer: await image.png().toBuffer(), mime: 'image/png', ext: 'png' }
    : {
        buffer: await image.jpeg({ quality: 90, mozjpeg: true }).toBuffer(),
        mime: 'image/jpeg',
        ext: 'jpg',
      };
};

/** The formats a stored image can have, named as sharp names them. */
export type PostImageFormat = 'jpeg' | 'png' | 'gif' | 'webp';

const FORMAT_OF_EXTENSION: Record<string, PostImageFormat> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  gif: 'gif',
  webp: 'webp',
};

const formatOf = (path: string): PostImageFormat | undefined =>
  FORMAT_OF_EXTENSION[
    path.split(/[?#]/)[0].split('.').pop()?.toLowerCase() || ''
  ];

/** Whether a stored file is a picture, by its ending. */
export const isPostImage = (path: string): boolean => !!formatOf(path);

/**
 * Whether a stored file has to be converted before a platform that takes only
 * `accepted` can publish it. Videos and unknown endings never do.
 */
export const needsConversion = (
  path: string,
  accepted?: PostImageFormat[]
): boolean => {
  const format = formatOf(path);
  return !!accepted && !!format && !accepted.includes(format);
};

/**
 * The picture in a format the platform takes: JPEG, or PNG when it has
 * transparency and the platform takes PNG. Where only JPEG works, what was
 * transparent becomes white (on its own, JPEG would turn it black). An
 * animation becomes its first frame.
 */
export const toAcceptedImage = async (
  buffer: Buffer,
  accepted: PostImageFormat[],
  size?: { width: number; height: number }
): Promise<{ buffer: Buffer; mime: string }> => {
  const image = sharp(buffer, { limitInputPixels: 100_000_000 }).rotate();
  if (size) image.resize({ ...size, fit: 'fill' });
  if (accepted.includes('png') && !(await image.stats()).isOpaque) {
    return { buffer: await image.png().toBuffer(), mime: 'image/png' };
  }
  return {
    buffer: await image
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer(),
    mime: 'image/jpeg',
  };
};

/** The largest picture a platform takes, whichever way up it is. */
export type PostImageLimit = { shorterSide: number; longerSide: number };

/**
 * The size, as it is seen (EXIF turn applied), that a picture has to be made
 * smaller to. Undefined when it already fits.
 */
export const smallerSize = async (
  buffer: Buffer,
  limit: PostImageLimit
): Promise<{ width: number; height: number } | undefined> => {
  const {
    width = 0,
    height = 0,
    orientation = 1,
  } = await sharp(buffer, { limitInputPixels: 100_000_000 }).metadata();
  const scale = Math.min(
    limit.shorterSide / Math.min(width, height),
    limit.longerSide / Math.max(width, height)
  );
  if (!(scale < 1)) return undefined;
  const [seenWidth, seenHeight] =
    orientation >= 5 ? [height, width] : [width, height];
  return {
    width: Math.max(1, Math.floor(seenWidth * scale)),
    height: Math.max(1, Math.floor(seenHeight * scale)),
  };
};

/** What an assistant is told about formats: the in-app agent and MCP clients. */
export const IMAGE_FORMATS_RULE =
  'JPEG, PNG, GIF and WebP images can be attached for every channel, so nobody has to convert a file first: when a platform does not take the format (Instagram takes only JPEG), Postra converts the image when it publishes. Transparency becomes white on Instagram, and a GIF becomes a still picture on Instagram, Threads, TikTok and Google Business Profile. A picture too large for TikTok is made smaller. The file in the media library stays as it was uploaded.';
