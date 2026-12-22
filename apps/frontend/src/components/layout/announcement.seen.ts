// Which announcements this browser has already read. The banner used to stay
// until its end date for everyone, with no way to close it: a week of the same
// line above the calendar for somebody who read it on the first day.

export type AnnouncementColor = 'INFO' | 'WARNING' | 'ERROR';

export interface AnnouncementLike {
  id: string;
  color: AnnouncementColor;
}

// Kept per person: two people who share a browser each get to read it.
export const seenKey = (userId?: string) =>
  `postra:announcements-seen:${userId || 'anonymous'}`;

// Enough for every announcement that can be live at once, many times over.
const SEEN_LIMIT = 50;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

// News can be put away once read. A warning or an error describes something
// still going on (maintenance, an outage), so it stays until it ends.
export const canClose = (announcement: AnnouncementLike) =>
  announcement.color !== 'WARNING' && announcement.color !== 'ERROR';

// A browser that blocks site data throws on the very mention of
// `localStorage`, before anything is read from it.
export const browserStorage = (): Storage | undefined => {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

export const readSeen = (key: string, storage?: Storage): string[] => {
  try {
    const value = JSON.parse(storage?.getItem(key) || '[]');
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === 'string')
      : [];
  } catch {
    // Storage turned off or holding something else: nothing has been read.
    return [];
  }
};

export const writeSeen = (key: string, seen: string[], storage?: Storage) => {
  try {
    storage?.setItem(key, JSON.stringify(seen));
  } catch {
    // Storage turned off: the banner stays closed until the page is reloaded.
  }
};

export const stillShown = <T extends AnnouncementLike>(
  announcements: T[],
  seen: string[]
) =>
  announcements.filter(
    (announcement) => !canClose(announcement) || !seen.includes(announcement.id)
  );

export const afterReading = (
  shown: AnnouncementLike[],
  seen: string[]
): string[] =>
  [
    ...new Set([...seen, ...shown.filter(canClose).map(({ id }) => id)]),
  ].slice(-SEEN_LIMIT);
