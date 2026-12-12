/**
 * The value without the slashes at its end. A loop, not `/\/+$/`: on a
 * value someone else sends, that regular expression takes quadratic time on
 * a long run of slashes followed by anything else (40 000 slashes: about
 * half a second of a blocked event loop), CodeQL js/polynomial-redos.
 */
export const trimTrailingSlashes = (value: string): string => {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47 /* '/' */) end -= 1;
  return end === value.length ? value : value.slice(0, end);
};
