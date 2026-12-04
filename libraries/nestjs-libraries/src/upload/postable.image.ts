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
