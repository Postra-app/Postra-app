// "Join clips": what the form sends to POST /media/video-montage/start. The
// server is the judge of everything (it knows how long each clip is); this
// only turns what was typed into numbers and stops the request that cannot
// be meant.

export const JOIN_MAX_CLIPS = 10;

export type JoinShape = 'auto' | 'vertical' | 'horizontal' | 'square';

export interface JoinClip {
  /** Row key: the same library clip can be in the list twice. */
  key: string;
  id: string;
  path: string;
  poster?: string | null;
  /** The file's name in the library, to tell the rows apart. */
  name?: string | null;
  start: string;
  end: string;
  caption: string;
}

/** Seconds as typed: empty is "not set", a comma is a decimal point. */
export const typedSeconds = (value: string): number | undefined => {
  const text = value.trim().replace(',', '.');
  if (!text) return undefined;
  const seconds = Number(text);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : Number.NaN;
};

export type JoinProblem =
  | { kind: 'empty' }
  | { kind: 'number'; clip: number }
  | { kind: 'order'; clip: number };

/** The first thing in the form that cannot be sent, or null. */
export const joinProblem = (clips: JoinClip[]): JoinProblem | null => {
  if (!clips.length) return { kind: 'empty' };
  for (const [index, clip] of clips.entries()) {
    const start = typedSeconds(clip.start);
    const end = typedSeconds(clip.end);
    if (Number.isNaN(start) || Number.isNaN(end)) {
      return { kind: 'number', clip: index + 1 };
    }
    if (start !== undefined && end !== undefined && end <= start) {
      return { kind: 'order', clip: index + 1 };
    }
  }
  return null;
};

export const joinRequest = (
  clips: JoinClip[],
  shape: JoinShape,
  endCard: { on: boolean; text: string }
) => ({
  clips: clips.map((clip) => {
    const start = typedSeconds(clip.start);
    const end = typedSeconds(clip.end);
    const caption = clip.caption.trim();
    return {
      id: clip.id,
      ...(start !== undefined ? { start } : {}),
      ...(end !== undefined ? { end } : {}),
      ...(caption ? { caption } : {}),
    };
  }),
  ...(shape === 'auto' ? {} : { output: shape }),
  ...(endCard.on
    ? { endCard: endCard.text.trim() ? { text: endCard.text.trim() } : {} }
    : {}),
});

/** Moves the row at `from` one place up (-1) or down (+1). */
export const moveClip = <T>(clips: T[], from: number, by: -1 | 1): T[] => {
  const to = from + by;
  if (to < 0 || to >= clips.length) return clips;
  const next = [...clips];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
};
