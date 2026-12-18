// Server-sent events from one of our POST endpoints (`data: {...}` blocks),
// each handed over parsed, in order, until the stream ends.
export const readEventStream = async (
  body: ReadableStream<Uint8Array>,
  onEvent: (event: Record<string, unknown>) => void
): Promise<void> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const take = (block: string) => {
    const line = block.split('\n').find((l) => l.startsWith('data: '));
    if (!line) return;
    try {
      onEvent(JSON.parse(line.slice(6)));
    } catch {
      // Not one of ours; skip it.
    }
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
};
