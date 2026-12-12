import type { FeatureOutcome } from './feature-events.record';

/**
 * What a publish failure was, as a code and an outcome, from the `err` the
 * post workflow hands to changeState: one of its own fixed sentences, or the
 * activity failure Temporal serialised (its cause carries the type the
 * activity threw: refresh_token, bad_body, publish_unknown...).
 *
 * `rejected` is a post we did not send because of the account's own state
 * (no plan, the channel switched off, a platform that has no comments);
 * everything else is `failed`: the customer expected it to go out and it
 * did not. The platform's own message is never the code: it stays in
 * Post.error and Errors, redacted.
 */
const SENTENCES: [RegExp, string, FeatureOutcome][] = [
  [/^No Post$/, 'NO_POST', 'failed'],
  [/^Already posted$/, 'ALREADY_POSTED', 'rejected'],
  [/^Refresh channel needed$/, 'REFRESH_NEEDED', 'failed'],
  [/^Channel disabled$/, 'CHANNEL_DISABLED', 'rejected'],
  [/^Not sent: your Postra plan is not active/, 'NO_PLAN', 'rejected'],
  [/^Comment not published:/, 'COMMENT_NOT_ALLOWED', 'rejected'],
];

const TYPE = /^[A-Za-z0-9_]{1,60}$/;

export const publishFailure = (
  err: unknown
): { outcome: FeatureOutcome; code: string } => {
  let parsed = err;
  if (typeof err === 'string') {
    for (const [pattern, code, outcome] of SENTENCES) {
      if (pattern.test(err)) return { code, outcome };
    }
    try {
      parsed = JSON.parse(err);
    } catch {
      return { code: 'PUBLISH_ERROR', outcome: 'failed' };
    }
  }
  if (parsed && typeof parsed === 'object') {
    const e = parsed as {
      type?: unknown;
      cause?: { type?: unknown; cause?: { type?: unknown } };
    };
    const type = e.cause?.type ?? e.type ?? e.cause?.cause?.type;
    if (typeof type === 'string' && TYPE.test(type)) {
      return { code: type.toUpperCase(), outcome: 'failed' };
    }
  }
  return { code: 'PUBLISH_ERROR', outcome: 'failed' };
};
