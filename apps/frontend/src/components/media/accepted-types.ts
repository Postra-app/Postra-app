// What the uploader takes, in one place: the check before an upload and the
// file picker's `accept` read the same list, so they cannot drift apart.
const IMAGES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
];
const CONTAINERS = ['video/mp4', 'video/mpeg', 'video/quicktime'];

/** "image/*,video/mp4" as the exact types a file may have when it is sent. */
export const expandTypes = (allowed: string, transcodes = false) =>
  allowed
    .split(',')
    .map((type) => type.trim())
    .filter(Boolean)
    .flatMap((type) => {
      if (type === 'image/*') return IMAGES;
      if (type === 'video/*') return CONTAINERS;
      if (type === 'video/mp4' && transcodes) return CONTAINERS;
      return [type];
    });

const takesVideo = (allowed: string) =>
  expandTypes(allowed).some((type) => type.startsWith('video/'));

/**
 * The file picker's `accept`. Exact types, not "image/*": Safari hands over an
 * iPhone photo as JPEG when HEIC is not on the list. QuickTime is on it because
 * the uploader turns an iPhone video into an MP4 (see isQuickTime).
 */
export const pickerAccept = (allowed: string) => {
  const types = expandTypes(allowed);
  return [
    ...new Set([
      ...types,
      ...(takesVideo(allowed) ? ['video/quicktime', '.mov'] : []),
    ]),
  ].join(',');
};

/**
 * A QuickTime file (what an iPhone records) where video is taken. Some sources
 * give a .mov no type at all, so the name counts too.
 */
export const isQuickTime = (
  file: { name?: string; type?: string },
  allowed: string
) =>
  takesVideo(allowed) &&
  (file.type === 'video/quicktime' ||
    ((!file.type || file.type === 'application/octet-stream') &&
      /\.mov$/i.test(file.name || '')));

/** "IMG_0001.MOV" -> "IMG_0001.mp4". */
export const asMp4Name = (name: string) => name.replace(/\.mov$/i, '') + '.mp4';

/**
 * A file our own checks refused. The customer has already been told why, so
 * the uploader's generic "Upload failed" stays quiet, and `name` becomes the
 * code in the feature log: "Error" alone did not say what was refused.
 */
export class UploadRefused extends Error {
  constructor(code: string, message: string) {
    super(message);
    this.name = code;
  }
}
