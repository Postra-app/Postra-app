const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The suggested closing text is plain, with line breaks; what the editor
// returns after an edit is HTML, like every other part of the thread.
export const toEditorHtml = (text: string) =>
  /<[a-z][^>]*>/i.test(text)
    ? text
    : text
        .trim()
        .split('\n')
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('');

// "Add a thread finisher" (X, Threads) saves its text as the last post of the
// thread. The switch itself is not kept: opened again, the closing post is
// there with the others, and a second save must not add it twice.
export const withThreadFinisher = <T>(
  settings: Record<string, any> | undefined,
  values: T[],
  takesComments: boolean
) => {
  const {
    active_thread_finisher: active,
    thread_finisher: text,
    ...rest
  } = settings || {};
  const content = toEditorHtml(String(text || ''));
  // anything between the tags other than spaces
  const hasText = />(?:\s|&nbsp;)*(?!&nbsp;)[^<\s]/.test(content);

  return {
    settings: rest,
    values:
      active && hasText && takesComments
        ? [...values, { content, delay: 0, media: [] as never[] }]
        : values,
  };
};
