// Reads the rewrite from /media/ai-edit/stream: server-sent events, each
// `data: {...}` - the text as it grows, then `{done, text}`, or `{error}` when
// the model failed after the first piece.

export interface AiEditStreamResult {
  text?: string;
  /** Set when the server gave up mid-stream; may be empty. */
  error?: string;
}

export const readAiEditStream = async (
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void
): Promise<AiEditStreamResult> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: AiEditStreamResult = {};
  const take = (block: string) => {
    const line = block.split('\n').find((l) => l.startsWith('data: '));
    if (!line) return;
    let event: { text?: string; done?: boolean; error?: string };
    try {
      event = JSON.parse(line.slice(6));
    } catch {
      return;
    }
    if (event.error !== undefined) result = { error: event.error };
    else if (event.done) result = { text: event.text };
    else if (typeof event.text === 'string') onText(event.text);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: !done });
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      take(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf('\n\n');
    }
    if (done) break;
  }
  if (buffer.trim()) take(buffer);
  return result;
};
