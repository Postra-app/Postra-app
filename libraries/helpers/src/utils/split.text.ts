/** Where to cut so the head holds at most `max` characters: after the last
 *  full sentence or line, else between words, else at the limit. */
const cutPoint = (text: string, max: number): number => {
  const head = text.slice(0, max);
  let cut = 0;
  for (const match of text.slice(0, max + 1).matchAll(/[.!?…](?=\s)|\n/g)) {
    cut = match.index + 1;
  }
  // A short first sentence would leave a nearly empty part behind it.
  if (cut < max / 3) {
    cut = /\s/.test(text[max] ?? '') ? max : head.search(/\s\S*$/);
  }
  if (cut <= 0) cut = max;
  // An emoji is two units: do not cut through it.
  return /[\uD800-\uDBFF]/.test(text[cut - 1]) && cut > 1 ? cut - 1 : cut;
};

/** The text in parts of at most `max` characters, every word kept. */
export const splitText = (text: string, max: number): string[] => {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const cut = cutPoint(rest, max);
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
};

/** The start of the text, at most `max` characters, ending on a whole word. */
export const cutAtWord = (text: string, max: number): string => {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max + 1).replace(/\s+\S*$/, '');
  return head.slice(0, max).replace(/[\s,;:(-]+$/, '');
};

/** Whether the parts hold the text word for word, in order; only spaces and
 *  line breaks may differ. */
export const keepsEveryWord = (parts: string[], text: string): boolean => {
  const bare = (value: string) => value.replace(/\s+/g, '');
  return bare(parts.join('')) === bare(text);
};
