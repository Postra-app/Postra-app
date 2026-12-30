/**
 * Which of our own texts a message on the screen was made of.
 *
 * A message reaches the toaster (or an inline alert) as finished text, in the
 * customer's language, sometimes with a file name or an answer of the server
 * in it. The text may carry the customer's data, so it is never reported;
 * the key it was translated from is ours and says what the message was.
 *
 * i18next hands every text it produces to `rememberText` (i18next.ts), so a
 * message is named without its call site having to do anything.
 */
const KEY = /^[A-Za-z][A-Za-z0-9_-]{1,59}$/;
// More than one screenful of texts, far less than would be felt.
const MAX_TEXTS = 4000;
// Shorter than this, a text ("Post", "OK") is found inside many others.
const MIN_PART = 8;
const PLACEHOLDER = /\{\{?[^{}]*\}?\}/;

const texts = new Map<string, string>();

export const rememberText = (key: unknown, text: unknown) => {
  const name = Array.isArray(key) ? key[key.length - 1] : key;
  if (typeof text !== 'string' || !text) return;
  // Some old calls use the English text itself as the key.
  if (typeof name !== 'string' || !KEY.test(name)) return;
  if (texts.has(text)) texts.delete(text);
  else if (texts.size >= MAX_TEXTS) {
    texts.delete(texts.keys().next().value as string);
  }
  texts.set(text, name);
};

/** How much of the message this text accounts for; 0 when it is not in it. */
const covered = (message: string, text: string) => {
  let from = 0;
  let length = 0;
  for (const part of text.split(PLACEHOLDER)) {
    const at = message.indexOf(part, from);
    if (at < 0) return 0;
    from = at + part.length;
    length += part.trim().length;
  }
  return length >= MIN_PART ? length : 0;
};

/**
 * The key of the text a message was made of: the text itself, or the longest
 * one inside it ("Could not delete the post: <what the server said>").
 */
export const messageKey = (message: unknown): string | undefined => {
  if (typeof message !== 'string') return undefined;
  const exact = texts.get(message);
  if (exact) return exact;
  let best: string | undefined;
  let most = 0;
  texts.forEach((key, text) => {
    const length = covered(message, text);
    if (length > most) {
      most = length;
      best = key;
    }
  });
  return best;
};

// Requests the API refused a moment ago. A message shown right after one is
// most likely about it, and then the reason is in the server's own record.
// It is a hint and named as one (`after_http_500_DELETE`); with several
// different refusals nobody can say which it was, so none is named.
const REFUSED_FOR_MS = 5000;
let refused: { answer: string; at: number }[] = [];

const recentRefusals = () => {
  const now = Date.now();
  refused = refused.filter(({ at }) => now - at <= REFUSED_FOR_MS);
  return refused;
};

export const noteRefusedRequest = (request: {
  status: number;
  method: string;
}) => {
  recentRefusals().push({
    answer: `${request.status}_${request.method}`,
    at: Date.now(),
  });
};

/**
 * What a message was, in our words only: `media_delete_failed`,
 * `media_delete_failed.after_http_500_DELETE`, or `no_key` for a text that did not
 * come from us (an answer of the server shown as it is).
 */
export const messageReason = (message: unknown, withRequest = true) => {
  const answers = withRequest
    ? new Set(recentRefusals().map(({ answer }) => answer))
    : new Set<string>();
  const after = answers.size === 1 ? `.after_http_${[...answers][0]}` : '';
  return `${messageKey(message) ?? 'no_key'}${after}`;
};
