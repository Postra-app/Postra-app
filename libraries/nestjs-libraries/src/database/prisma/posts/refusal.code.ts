/**
 * Why the composer refused a post, as a code for the feature report. The
 * report keeps no text a customer wrote: the words here are our own messages
 * and the names of our own settings, with numbers taken out so that one
 * reason is one code.
 */
export type PostCheck = {
  identifier: string;
  emptyContent: boolean;
  valid: boolean;
  /** Name of the setting that was refused, as our DTO calls it. */
  settingsField: string;
  errors: string | true;
  /** The check itself fell over: its message may carry anything. */
  checkFailed: boolean;
  tooLong: boolean;
};

const words = (message: string) =>
  message
    .toLowerCase()
    .replace(/\d+/g, 'n')
    .replace(/[^a-z]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50)
    .replace(/_+$/, '');

// In the order the composer shows them: it stops at the first.
export const refusalCode = (check: PostCheck): string | null => {
  const reason = check.emptyContent
    ? 'empty'
    : !check.valid
    ? `settings.${words(check.settingsField) || 'unknown'}`
    : check.checkFailed
    ? 'media.check_failed'
    : check.errors !== true
    ? `media.${words(check.errors)}`
    : check.tooLong
    ? 'too_long'
    : null;
  return reason && `${check.identifier}.${reason}`;
};
