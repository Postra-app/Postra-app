// Reads the rewrite from /media/ai-edit/stream: the text as it grows, then
// `{done, text}`, or `{error}` when the model failed after the first piece.
import { readEventStream } from '@gitroom/frontend/components/ai/read-event-stream';

export interface AiEditStreamResult {
  text?: string;
  /** Set when the server gave up mid-stream; may be empty. */
  error?: string;
}

export const readAiEditStream = async (
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void
): Promise<AiEditStreamResult> => {
  let result: AiEditStreamResult = {};
  await readEventStream(body, (event) => {
    if (event.error !== undefined) result = { error: String(event.error) };
    else if (event.done) result = { text: event.text as string | undefined };
    else if (typeof event.text === 'string') onText(event.text);
  });
  return result;
};
