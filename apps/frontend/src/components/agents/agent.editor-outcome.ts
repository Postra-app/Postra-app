/**
 * What the assistant is told after it opened the post editor (manualPosting).
 * The editors open one after the other; closing one without saving stops the
 * rest. Before, a close left the chat at "Opening the editor…" for good and
 * the assistant never heard back (production, 2026-12-04).
 */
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
