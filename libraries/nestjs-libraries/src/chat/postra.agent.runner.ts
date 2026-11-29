import { randomUUID } from 'node:crypto';
import { InMemoryAgentRunner } from '@copilotkit/runtime/v2';
import type { BaseEvent, Message } from '@ag-ui/core';
import { EventType } from '@ag-ui/core';
import { Observable } from 'rxjs';

// A chat message as the chat shows it (AG-UI): text only.
export type ChatHistoryMessage = Extract<Message, { role: 'user' | 'assistant' }>;

// Mastra keeps each message as parts. The chat shows the text; an answer that
// was only a tool call (opening a post in Create Post, say) has none and is
// left out rather than drawn as an empty bubble.
export const historyMessages = (stored: any[] | undefined): ChatHistoryMessage[] =>
  (stored || [])
    .filter((p) => p?.role === 'user' || p?.role === 'assistant')
    .map(
      (p) =>
        ({
          id: String(p.id),
          role: p.role,
          content:
            p.content?.content ||
            (p.content?.parts || [])
              .map((part: any) => (part?.type === 'text' ? part.text : ''))
              .join(''),
        }) as ChatHistoryMessage
    )
    .filter((m) => String(m.content || '').trim() !== '');

/**
 * Opening a chat connects to its thread (CopilotKit agent/connect) and the
 * chat shows what the runtime's runner answers. The default runner replays
 * only the runs it holds in this process's memory, so after a deploy, on the
 * other server, or for any chat not touched since the process started, a chat
 * opened from its address showed only the greeting. This runner answers with
 * the thread's messages from Mastra's memory instead, every one of them; a
 * thread with a run going on in this process is still joined live.
 *
 * @ag-ui/client and the runtime pin their own rxjs (7.8.1), the project has
 * 7.8.2: the Observable types differ by name only and rxjs 7 observables
 * interoperate, so the stream is typed loosely here.
 */
export class PostraAgentRunner extends InMemoryAgentRunner {
  constructor(
    private readonly history: (threadId: string) => Promise<any[] | undefined>
  ) {
    super();
  }

  override connect(request: Parameters<InMemoryAgentRunner['connect']>[0]): any {
    return new Observable<BaseEvent>((subscriber) => {
      let live: { unsubscribe: () => void } | undefined;
      (async () => {
        const { threadId } = request;
        if (await this.isRunning({ threadId, ownerId: request.ownerId })) {
          live = (super.connect(request) as any).subscribe(subscriber);
          return;
        }
        const runId = randomUUID();
        const messages = historyMessages(await this.history(threadId));
        subscriber.next({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
        subscriber.next({ type: EventType.MESSAGES_SNAPSHOT, messages } as BaseEvent);
        subscriber.next({ type: EventType.RUN_FINISHED, threadId, runId } as BaseEvent);
        subscriber.complete();
      })().catch((err) => subscriber.error(err));
      return () => live?.unsubscribe();
    });
  }
}
