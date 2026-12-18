import striptags from 'striptags';

const LINE_BREAKS =
  /<br\s*\/?>|<\/(?:p|div|h[1-6]|li|tr|table|blockquote|section|header|footer|article|ul|ol)\s*>/gi;

// The body reaching this function can be text a customer typed (alt text,
// their own posts), so every step below runs in time linear in its length.
// Regular expressions that look for an opening tag and then lazily for its
// end backtrack over the rest of the text from every opening that has no
// end, which is quadratic: thousands of "<a href=" or "<style" without a
// close held the server for seconds.

const HIDDEN_OPEN = /<(style|script|head|title)\b/gi;

const isSpace = (char: string) => /\s/.test(char);

/** Index just past `</tag\s*>` at or after `from`, or -1 when there is none. */
const closingTagEnd = (lower: string, tag: string, from: number): number => {
  const marker = `</${tag}`;
  for (let at = lower.indexOf(marker, from); at >= 0; at = lower.indexOf(marker, at + 1)) {
    let end = at + marker.length;
    while (end < lower.length && isSpace(lower[end])) end++;
    if (lower[end] === '>') return end + 1;
  }
  return -1;
};

/** Drops `<style>`, `<script>`, `<head>` and `<title>` blocks with their content. */
const dropHiddenBlocks = (input: string): string => {
  const lower = input.toLowerCase();
  // A tag whose close is missing after one opening is missing after every
  // later opening too, so it is not looked for again.
  const unclosed = new Set<string>();
  let nextGt = -1;
  let out = '';
  let kept = 0;
  HIDDEN_OPEN.lastIndex = 0;
  for (let open = HIDDEN_OPEN.exec(input); open; open = HIDDEN_OPEN.exec(input)) {
    const tag = open[1].toLowerCase();
    if (unclosed.has(tag)) continue;
    if (nextGt < HIDDEN_OPEN.lastIndex) nextGt = input.indexOf('>', HIDDEN_OPEN.lastIndex);
    if (nextGt < 0) break;
    const end = closingTagEnd(lower, tag, nextGt + 1);
    if (end < 0) {
      unclosed.add(tag);
      continue;
    }
    out += input.slice(kept, open.index);
    kept = end;
    HIDDEN_OPEN.lastIndex = end;
  }
  return out + input.slice(kept);
};

const dropComments = (input: string): string => {
  let out = '';
  let kept = 0;
  for (let open = input.indexOf('<!--'); open >= 0; open = input.indexOf('<!--', kept)) {
    const close = input.indexOf('-->', open + 4);
    if (close < 0) break;
    out += input.slice(kept, open);
    kept = close + 3;
  }
  return out + input.slice(kept);
};

/**
 * One pass leaves nested constructs behind: `<!--<!-- -->-->` loses the inner
 * comment and keeps the outer `-->`, and the same trick works on a style or
 * script block. Repeat until the string stops changing, which is also what
 * closes the incomplete-multi-character-sanitization finding on this file.
 */
const stripUntilStable = (input: string, strip: (text: string) => string): string => {
  let current = input;
  // A guard rather than a `while (true)`: each pass strictly shortens the
  // string, so this can only be reached by a pass that does not.
  for (let pass = 0; pass < 10; pass++) {
    const next = strip(current);
    if (next === current) return next;
    current = next;
  }
  return current;
};

const LINK_OPEN = /<a\b/gi;
const HREF = /href\s*=\s*/gi;

/** The href of an `<a …>` tag's text, as the browser reads it, or null. */
const hrefOf = (tag: string): string | null => {
  HREF.lastIndex = 0;
  for (let found = HREF.exec(tag); found; found = HREF.exec(tag)) {
    const start = HREF.lastIndex;
    const quote = tag[start];
    if (quote === '"' || quote === "'") {
      const end = tag.indexOf(quote, start + 1);
      if (end >= 0) return tag.slice(start + 1, end);
      continue;
    }
    let end = start;
    while (end < tag.length && !isSpace(tag[end]) && !`"'>`.includes(tag[end])) end++;
    if (end > start) return tag.slice(start, end);
  }
  return null;
};

/** Index of the `>` that ends the tag opened at `from`, quotes respected, or -1. */
const tagEnd = (input: string, from: number): number => {
  let quote = '';
  for (let at = from; at < input.length; at++) {
    const char = input[at];
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return at;
    }
  }
  return -1;
};

/** `<a href="x">label</a>` becomes `label (x)`; a link without an href keeps its markup. */
const linksAsText = (input: string): string => {
  const lower = input.toLowerCase();
  let out = '';
  let kept = 0;
  LINK_OPEN.lastIndex = 0;
  for (let open = LINK_OPEN.exec(input); open; open = LINK_OPEN.exec(input)) {
    const openEnd = tagEnd(input, LINK_OPEN.lastIndex);
    // Without the end of this tag, or a closing </a> after it, no later
    // link can be complete either.
    if (openEnd < 0) break;
    const close = closingTagEnd(lower, 'a', openEnd + 1);
    if (close < 0) break;
    const href = hrefOf(input.slice(LINK_OPEN.lastIndex, openEnd))?.trim();
    if (href === undefined || href === null) {
      LINK_OPEN.lastIndex = openEnd + 1;
      continue;
    }
    const labelEnd = lower.lastIndexOf('</a', close);
    const text = striptags(input.slice(openEnd + 1, labelEnd)).replace(/\s+/g, ' ').trim();
    out += input.slice(kept, open.index);
    out += !href ? text : !text || text === href ? href : `${text} (${href})`;
    kept = close;
    LINK_OPEN.lastIndex = close;
  }
  return out + input.slice(kept);
};

/**
 * Renders an HTML email body as readable plain text for the `text/plain`
 * alternative part.
 *
 * Reusing the HTML source as the plain-text part means every reader that
 * prefers plain text — the SES inbound forwarder, watch and notification
 * previews, text-only clients — shows raw markup instead of the message, and
 * the mismatch between the two parts is a spam-filter signal.
 */
export const htmlToText = (html: string): string => {
  const source = html || '';
  let withoutHidden = stripUntilStable(
    stripUntilStable(source, dropHiddenBlocks),
    dropComments
  );

  // A comment inside a comment leaves the outer `-->` behind, because the
  // match is non-greedy and stops at the first close. Only clean up the
  // orphaned markers when this body actually had a comment in it - otherwise
  // an email that simply writes "click here --> now" loses its arrow.
  if (source.includes('<!--')) {
    withoutHidden = withoutHidden.split('-->').join('').split('<!--').join('');
  }

  // Keep the destination visible: a plain-text reader has no other way to
  // follow a link once the markup is gone.
  const withLinks = linksAsText(withoutHidden);

  return (
    striptags(withLinks.replace(LINE_BREAKS, '\n'))
      // Unescape &amp; LAST: doing it first turns already-escaped text like
      // "&amp;lt;" into "&lt;" which the replaces below decode again (CodeQL
      // double-unescaping) — same ordering rule as stripHtmlValidation.
      .replace(/&nbsp;/gi, ' ')
      .replace(/&gt;/gi, '>')
      .replace(/&lt;/gi, '<')
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&')
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
};
