/**
 * What the assistant is told after it opened the post editor (manualPosting).
 * The editors open one after the other; closing one without saving stops the
 * rest, and the assistant hears how many were saved, so the chat does not
 * stay at "Opening the editor…" waiting for an answer that never comes.
 */
export const CHANNELS_NOT_CONNECTED = 'These channels are not connected';

export const editorOutcome = (saved: number, total: number, closed: boolean): string => {
  if (!closed) {
    return 'User scheduled all the posts';
  }
  const rest = total - saved - 1;
  return [
    `The user closed the editor without saving: ${saved} of ${total} posts were saved`,
    rest > 0 ? `, and the other ${rest} were not opened` : '',
    '. Do not open the editor again on your own: ask what they would like to do, for example save the posts as drafts.',
  ].join('');
};

/**
 * The whole answer. A missing channel comes first (the chat shows its own
 * notice when the answer starts with it), and a close is still reported after
 * it.
 */
export const editorAnswer = (
  saved: number,
  total: number,
  closed: boolean,
  notFound: string[]
): string => {
  if (!notFound.length) {
    return editorOutcome(saved, total, closed);
  }
  return [
    `${CHANNELS_NOT_CONNECTED} to this organisation, so no editor was opened for them: ${notFound.join(', ')}. Ask the user to pick one of their connected channels.`,
    closed ? ` ${editorOutcome(saved, total, true)}` : '',
  ].join('');
};
