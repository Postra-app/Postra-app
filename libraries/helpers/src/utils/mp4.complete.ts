// A playable MP4 has a top-level `moov` box: the index of the file. Encoders
// write it last (or rewrite the file with it first), so a file taken before
// the export finished has only `ftyp` and `mdat`: it passes a check of its
// first bytes and cannot be played or published anywhere (upstream PR #1860).
// A copy that stopped half way is the other kind: the index may be there,
// and the pictures end before the length written for them.

/** Reads `length` bytes from `start`; fewer when the file ends first. */
export type ByteReader = (start: number, length: number) => Promise<Uint8Array>;

export const INCOMPLETE_MP4 =
  'This video file is not complete, so it cannot be played or posted. Export or save it again, then upload the new file.';

// A whole film has a handful of top-level boxes before `moov`, and a
// fragmented one has `moov` right after `ftyp`. A file that is still going
// after this many is not the cut-off export this looks for, so it passes.
const MAX_BOXES = 64;

export async function mp4HasMoov(
  read: ByteReader,
  total: number
): Promise<boolean> {
  // Once the index is found whole, only pictures that stop short of their
  // own length can still fail the file; stray bytes after a film do not.
  let indexed = false;
  let offset = 0;
  for (let boxes = 0; offset + 8 <= total; boxes++) {
    if (boxes >= MAX_BOXES) {
      return true;
    }
    const head = await read(offset, 16);
    if (head.length < 8) {
      return indexed;
    }
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
    let size = view.getUint32(0);
    if (size === 1) {
      // A 64-bit size follows the type; its header alone is 16 bytes.
      if (head.length < 16) {
        return indexed;
      }
      size = view.getUint32(8) * 2 ** 32 + view.getUint32(12);
      if (size < 16 || !Number.isSafeInteger(size)) {
        return indexed;
      }
    } else if (size === 0) {
      // The box runs to the end of the file.
      size = total - offset;
    } else if (size < 8) {
      return indexed;
    }
    const whole = offset + size <= total;
    if (type === 'moov') {
      // An index cut short is no index.
      if (!whole) {
        return false;
      }
      indexed = true;
    } else if (type === 'mdat' && !whole) {
      // A copy that stopped half way: the pictures end before the length
      // written for them, wherever the index is.
      return false;
    }
    offset += size;
  }
  return indexed;
}

/** The same check for a file held in memory. */
export const isCompleteMp4 = (bytes: Uint8Array): Promise<boolean> =>
  mp4HasMoov(
    async (start, length) => bytes.subarray(start, start + length),
    bytes.length
  );
