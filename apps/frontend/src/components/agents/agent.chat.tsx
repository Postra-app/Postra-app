'use client';

// The assistant's styles load with the assistant, not on every page.
import '@copilotkit/react-ui/styles.css';
import { useIntegrationList } from '@gitroom/frontend/components/launches/helpers/use.integration.list';
import React, {
  FC,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  CopilotChat,
  CopilotKitCSSProperties,
  InputProps,
  UserMessageProps,
} from '@copilotkit/react-ui';
import DOMPurify from 'dompurify';
import { Input } from '@gitroom/frontend/components/agents/agent.input';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import {
  CopilotKit,
  useCopilotAction,
  useCopilotChatInternal,
} from '@copilotkit/react-core';
import {
  MediaPortal,
  PropertiesContext,
} from '@gitroom/frontend/components/agents/agent';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import {
  isChatMediaAllowed,
  SafeChatImage,
} from '@gitroom/frontend/components/agents/agent.safe-media';
import { useParams } from 'next/navigation';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { rememberAgentThread } from '@gitroom/frontend/components/agents/agent.last-thread';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import dynamic from 'next/dynamic';
// The composer pulls ~13 @tiptap packages: load it when the modal opens. A
// static import here put it into this route's bundle, and the menu prefetches
// every route, so each page downloaded the editor (387 KB) up front.
const AddEditModal = dynamic(
  () =>
    import('@gitroom/frontend/components/new-launch/add.edit.modal').then(
      (mod) => mod.AddEditModal
    ),
  { ssr: false }
);
import dayjs from 'dayjs';
import { fromUtc } from '@gitroom/frontend/components/layout/set.timezone';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { ExistingDataContextProvider } from '@gitroom/frontend/components/launches/helpers/use.existing.data';
import { AGENT_FAIR_USE_MESSAGES } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import useSWR from 'swr';
import { WaitingStatus } from '@gitroom/frontend/components/ui/waiting-status';
import { useToaster } from '@gitroom/react/toaster/toaster';

// The runtime client reports a refused run as "HTTP 429: {"error": "..."}".
// The server's own sentence is what the person should read (another chat is
// still answering, the monthly limit); anything else gets a generic one.
export const agentErrorMessage = (error: unknown): string | null => {
  const text = error instanceof Error ? error.message : String(error ?? '');
  const match = text.match(/HTTP (\d{3}): (\{[\s\S]*\})/);
  if (!match) return null;
  try {
    const body = JSON.parse(match[2]);
    return typeof body?.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
};

export const AgentChat: FC = () => {
  const { backendUrl } = useVariables();
  const params = useParams<{ id: string }>();
  const { properties } = useContext(PropertiesContext);
  const t = useT();
  const fetch = useFetch();
  const user = useUser();
  // Coming back to the agent page opens this chat again (agent.start.tsx).
  useEffect(() => {
    if (user?.id && user?.orgId && params.id) {
      rememberAgentThread(user.id, user.orgId, params.id);
    }
  }, [user?.id, user?.orgId, params.id]);
  // Same fair use the backend enforces with a 402 (pricing.agent_messages) —
  // checked up-front so the user gets a clear banner instead of a failed send.
  const { data: agentCredits } = useSWR('/copilot/credits?type=ai_agent', async (url: string) =>
    (await fetch(url)).json()
  );
  if (agentCredits && agentCredits.credits <= 0) {
    return (
      <div className="flex-1 flex items-center justify-center px-[24px]">
        <div className="max-w-[440px] text-center flex flex-col gap-[10px]">
          <div className="text-[17px] font-[650] text-newTextColor">
            {t('agent_limit_title', 'Monthly AI assistant limit reached')}
          </div>
          <div className="text-[13.5px] text-newTextColor/70">
            {agentCredits.limit < AGENT_FAIR_USE_MESSAGES
              ? t(
                  'agent_trial_limit_description',
                  "You have used the {{questions}} questions to the AI assistant included in the trial. Your plan's full allowance opens with the first payment, or straight away if you end the trial early in Billing.",
                  { questions: agentCredits.limit }
                )
              : t(
                  'agent_fair_use_description',
                  "You have asked the AI assistant {{questions}} questions this month - the fair-use limit, the same on every plan. It resets with your next billing month.",
                  { questions: AGENT_FAIR_USE_MESSAGES.toLocaleString('en-GB') }
                )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <CopilotKit
      {...(params.id === 'new' ? {} : { threadId: params.id })}
      credentials="include"
      runtimeUrl={backendUrl + '/copilot/agent'}
      useSingleEndpoint={true}
      showDevConsole={false}
      agent="postra"
      properties={{
        integrations: properties,
      }}
    >
      <Hooks />
      <RefusalToast />
      <LoadMessages id={params.id} />
      <div
        style={
          {
            '--copilot-kit-primary-color': '#38bdf8',
            '--copilot-kit-background-color': 'rgba(15,23,42,0.72)',
          } as CopilotKitCSSProperties
        }
        className="agent-chat-shell trz agent flex flex-col gap-[15px] transition-all flex-1 items-center relative bg-[linear-gradient(180deg,rgba(10,14,26,0.94),rgba(8,14,28,0.98))]"
      >
        <div className="absolute left-0 w-full h-full px-[14px] pt-[14px] pb-[24px]">
          <style>{`
            @media (max-width: 767px) {
              .agent-chat-shell .copilotKitMessages,
              .agent-chat-shell .copilotKitMessagesContainer {
                width: 100% !important;
                max-width: 100% !important;
                align-self: stretch !important;
              }
              .agent-chat-shell .copilotKitMessages,
              .agent-chat-shell .copilotKitMessagesContainer {
                padding-left: 10px !important;
                padding-right: 10px !important;
              }
              .agent-chat-shell .copilotKitMessage.copilotKitUserMessage,
              .agent-chat-shell .copilotKitMessage.copilotKitAssistantMessage {
                max-width: 100% !important;
                width: 100% !important;
                margin-left: 0 !important;
                margin-right: 0 !important;
                min-width: 0 !important;
              }
            }
          `}</style>
          <CopilotChat
            className="w-full h-full"
            labels={{
              title: t('your_assistant', 'Your Assistant'),
              initial: t(
                'agent_welcome_message',
                `Hi! I'm your Postra agent 🙌🏻 Tell me what you want to publish - I'll schedule posts across multiple channels and generate images and videos.`
              ),
            }}
            // Replaces the three dots: the wait can take a minute, and a line
            // that changes shows the agent is still working.
            icons={{
              activityIcon: (
                <WaitingStatus
                  active
                  expectedSeconds={40}
                  messages={[
                    t('agent_status_thinking', 'Thinking…'),
                    t('agent_status_gathering', 'Gathering information…'),
                    t('agent_status_working', 'Working on it…'),
                    t('agent_status_finishing', 'Almost there…'),
                  ]}
                />
              ),
            }}
            UserMessage={Message}
            Input={NewInput}
            markdownTagRenderers={{ img: SafeChatImage }}
          />
        </div>
      </div>
    </CopilotKit>
  );
};

// A run the server refused (429 another chat answering, 402 the monthly limit)
// otherwise only reaches the console: the v1 provider's onError reports
// GraphQL errors only. The agent itself tells us its run failed.
const RefusalToast: FC = () => {
  const { agent } = useCopilotChatInternal();
  const toaster = useToaster();
  const t = useT();

  useEffect(() => {
    if (!agent) return;
    const subscription = agent.subscribe({
      onRunFailed: ({ error }: { error?: unknown }) => {
        toaster.show(
          agentErrorMessage(error) ||
            t('agent_error_generic', 'The AI assistant could not answer. Try again in a moment.'),
          'warning'
        );
      },
      // The model failed mid-run (OpenAI down): the stream answers 200 and
      // carries RUN_ERROR, which onRunFailed never sees, so the question was
      // left with no reply and no word why. The provider's text is not for
      // the person ("AI_APICallError: …"); the sentence every other AI
      // feature shows in an outage is.
      onRunErrorEvent: () => {
        toaster.show(
          t('ai_unavailable', 'AI is unavailable right now. Please try again in a few minutes.'),
          'warning'
        );
      },
    });
    return () => subscription.unsubscribe();
  }, [agent, toaster, t]);

  return null;
};

// A chat message as the chat shows it (AG-UI): text only.
type ChatMessage = { id: string; role: 'user' | 'assistant'; content: string };

// Mastra keeps each message as parts. The chat shows the text; an answer that
// was only a tool call (opening a post in Create Post, say) has none and is
// left out rather than drawn as an empty bubble.
export const historyMessages = (stored: any[]): ChatMessage[] =>
  (stored || [])
    .filter((p) => p?.role === 'user' || p?.role === 'assistant')
    .map((p) => ({
      id: String(p.id),
      role: p.role,
      content:
        p.content?.content ||
        (p.content?.parts || [])
          .map((part: any) => (part.type === 'text' ? part.text : ''))
          .join(''),
    }))
    .filter((m) => m.content.trim() !== '');

const LoadMessages: FC<{ id: string }> = ({ id }) => {
  // The messages of the chat itself (the agent's), the ones CopilotChat shows.
  // The older messages context only fed the agent while it was still
  // connecting to the thread: when the thread connected first, a history
  // loaded after it never reached the screen.
  const { messages, setMessages } = useCopilotChatInternal();
  const fetch = useFetch();
  const currentId = useRef<string | null>(null);
  const loaded = useRef<{ id: string; messages: ChatMessage[] } | null>(null);

  const loadMessages = useCallback(async (idToSet: string) => {
    const data = await (await fetch(`/copilot/${idToSet}/list`)).json();
    const list = historyMessages(data.messages);

    // Another chat was opened while this one loaded.
    if (currentId.current !== idToSet) {
      return;
    }

    loaded.current = { id: idToSet, messages: list };
    setMessages(list);
  }, []);

  useEffect(() => {
    currentId.current = id;
    if (id === 'new') {
      loaded.current = { id, messages: [] };
      setMessages([]);
      return;
    }
    loaded.current = null;
    loadMessages(id);
  }, [id]);

  // Opening the chat also connects CopilotKit to the thread (agent/connect).
  // The Mastra agent answers that with nothing, and when that answer comes
  // after the history it empties the chat. Put the history back; once the
  // chat has messages of its own, those are the ones to keep.
  useEffect(() => {
    if (loaded.current?.id !== id) {
      return;
    }

    if (messages.length) {
      return;
    }

    if (loaded.current.messages.length) {
      setMessages(loaded.current.messages);
    }
  }, [messages, id]);

  return null;
};

const Message: FC<UserMessageProps> = (props) => {
  const { uploadDirectory } = useVariables();
  const convertContentToImagesAndVideo = useMemo(() => {
    const own = (url: string) =>
      isChatMediaAllowed(url, uploadDirectory, window.location.origin);
    // Sanitized at the end — message content echoes user input, and the
    // regex templating alone is not an XSS boundary.
    const content = props.message?.content || '';
    const text =
      typeof content === 'string'
        ? content
        : content.map((p) => (p.type === 'text' ? p.text : '')).join('');
    const html = text
      .replace(/Video: (http.*mp4\n)/g, (match, p1) => {
        if (!own(p1.trim())) return match;
        return `<video controls class="h-[150px] w-[150px] rounded-[8px] mb-[10px]"><source src="${p1.trim()}" type="video/mp4">Your browser does not support the video tag.</video>`;
      })
      .replace(/Image: (http.*\n)/g, (match, p1) => {
        if (!own(p1.trim())) return match;
        return `<img alt="Image from the agent" src="${p1.trim()}" class="h-[150px] w-[150px] max-w-full border border-newBgColorInner" />`;
      })
      .replace(/\[\-\-Media\-\-\](.*)\[\-\-Media\-\-\]/g, (match, p1) => {
        return `<div class="flex justify-center mt-[20px]">${p1}</div>`;
      })
      .replace(
        /(\[--integrations--\][\s\S]*?\[--integrations--\])/g,
        (match, p1) => {
          return ``;
        }
      );
    return DOMPurify.sanitize(html, { ADD_ATTR: ['controls'] });
  }, [props.message?.content, uploadDirectory]);
  return (
    <div
      className="copilotKitMessage copilotKitUserMessage min-w-[300px]"
      dangerouslySetInnerHTML={{ __html: convertContentToImagesAndVideo }}
    />
  );
};
const NewInput: FC<InputProps> = (props) => {
  const [media, setMedia] = useState([] as { path: string; id: string }[]);
  const [value, setValue] = useState('');
  const { properties } = useContext(PropertiesContext);
  const t = useT();
  return (
    <>
      <MediaPortal
        value={value}
        media={media}
        setMedia={(e) => setMedia(e.target.value)}
      />
      <Input
        {...props}
        placeholder={t(
          'write_your_message_placeholder',
          'Write your message...'
        )}
        onChange={setValue}
        onSend={(text) => {
          const send = props.onSend(
            text +
              (media.length > 0
                ? '\n[--Media--]' +
                  media
                    .map((m) =>
                      hasExtension(m.path, 'mp4')
                        ? `Video: ${m.path}`
                        : `Image: ${m.path}`
                    )
                    .join('\n') +
                  '\n[--Media--]'
                : '') +
              `
${
  properties.length
    ? `[--integrations--]
Use the following social media platforms: ${JSON.stringify(
        properties.map((p) => ({
          id: p.id,
          platform: p.identifier,
          profilePicture: p.picture,
          additionalSettings: p.additionalSettings,
        }))
      )}
[--integrations--]`
    : ``
}`
          );
          setValue('');
          setMedia([]);
          return send;
        }}
      />
    </>
  );
};

/**
 * Delete and reschedule do not happen when the agent says so: the tool parks
 * the action on the server and returns a token, and this card is the only way
 * to spend it. Render-only (`available: 'disabled'`) so the model cannot call
 * it and cannot answer on the user's behalf.
 */
const ConfirmActionCard: FC<{
  result: {
    status?: string;
    token?: string;
    summary?: string;
    expiresInMinutes?: number;
  } | null;
  destructive: boolean;
}> = ({ result, destructive }) => {
  const t = useT();
  const fetch = useFetch();
  const [state, setState] = useState<
    'idle' | 'working' | 'approved' | 'declined' | 'error'
  >('idle');
  // The server's reason when it refused the action (a published post cannot
  // be moved back into the queue); empty for an expired card.
  const [refusal, setRefusal] = useState('');

  const act = useCallback(
    async (decision: 'approve' | 'decline') => {
      if (!result?.token) return;
      setState('working');
      try {
        const response = await fetch(
          `/copilot/pending/${result.token}/${decision}`,
          { method: 'POST' }
        );
        if (response.status === 400) {
          const body = await response.json().catch(() => ({}));
          setRefusal(typeof body?.message === 'string' ? body.message : '');
        }
        if (!response.ok) throw new Error(String(response.status));
        setState(decision === 'approve' ? 'approved' : 'declined');
      } catch {
        setState('error');
      }
    },
    [fetch, result?.token]
  );

  if (result?.status !== 'awaiting_confirmation' || !result?.token) return null;

  return (
    <div className="my-[10px] p-[14px] rounded-[8px] border border-newBorder bg-newColColor flex flex-col gap-[10px]">
      <div className="text-[13.5px] text-newTextColor">{result.summary}</div>

      {state === 'idle' || state === 'working' ? (
        <>
          <div className="flex gap-[8px]">
            <button
              type="button"
              disabled={state === 'working'}
              onClick={() => act('approve')}
              className={
                'h-[32px] px-[14px] rounded-[6px] text-[13px] font-[600] disabled:opacity-50 ' +
                (destructive
                  ? 'bg-red-500 text-white hover:bg-red-600'
                  : 'bg-[#38bdf8] text-[#06222e] hover:bg-[#7dd3fc]')
              }
            >
              {t('agent_confirm_approve', 'Approve')}
            </button>
            <button
              type="button"
              disabled={state === 'working'}
              onClick={() => act('decline')}
              className="h-[32px] px-[14px] rounded-[6px] text-[13px] text-newTextColor hover:bg-white/[0.08] disabled:opacity-50"
            >
              {t('agent_confirm_decline', 'Decline')}
            </button>
          </div>
          <div className="text-[11px] text-newTextColor/60">
            {t(
              'agent_confirm_hint',
              'Nothing happens until you approve it here.'
            )}
          </div>
        </>
      ) : null}

      {state === 'approved' && (
        <div className="text-[12.5px] text-[#38bdf8]">
          {t('agent_confirm_done', 'Done.')}
        </div>
      )}
      {state === 'declined' && (
        <div className="text-[12.5px] text-newTextColor/70">
          {t('agent_confirm_declined', 'Declined - nothing was changed.')}
        </div>
      )}
      {state === 'error' && (
        <div className="text-[12.5px] text-red-400">
          {refusal ||
            t(
              'agent_confirm_expired',
              'That confirmation is no longer valid. Ask the assistant again.'
            )}
        </div>
      )}
    </div>
  );
};

export const Hooks: FC = () => {
  const modals = useModals();

  useCopilotAction({
    name: 'deletePost',
    available: 'disabled',
    render: ({ status, result }) =>
      status === 'complete' ? (
        <ConfirmActionCard result={result} destructive={true} />
      ) : (
        <></>
      ),
  });

  useCopilotAction({
    name: 'reschedulePost',
    available: 'disabled',
    render: ({ status, result }) =>
      status === 'complete' ? (
        <ConfirmActionCard result={result} destructive={false} />
      ) : (
        <></>
      ),
  });

  useCopilotAction({
    name: 'manualPosting',
    description:
      'This tool should be triggered when the user wants to manually add the generated post',
    parameters: [
      {
        name: 'list',
        type: 'object[]',
        description:
          'list of posts to schedule to different social media (integration ids)',
        attributes: [
          {
            name: 'integrationId',
            type: 'string',
            description: 'The integration id',
          },
          {
            name: 'date',
            type: 'string',
            description: 'UTC date of the scheduled post',
          },
          {
            name: 'settings',
            type: 'object',
            description: 'Settings for the integration [input:settings]',
          },
          {
            name: 'posts',
            type: 'object[]',
            description: 'list of posts / comments (one under another)',
            attributes: [
              {
                name: 'content',
                type: 'string',
                description: 'the content of the post',
              },
              {
                name: 'attachments',
                type: 'object[]',
                description: 'list of attachments',
                attributes: [
                  {
                    name: 'id',
                    type: 'string',
                    description: 'id of the attachment',
                  },
                  {
                    name: 'path',
                    type: 'string',
                    description: 'url of the attachment',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    renderAndWaitForResponse: ({ args, status, respond, result }: any) => {
      if (status === 'executing') {
        return <OpenModal args={args} respond={respond} />;
      }
      // After the answer the tool's own message would vanish: keep saying
      // why no editor opened.
      if (
        typeof result === 'string' &&
        result.startsWith(CHANNELS_NOT_CONNECTED)
      ) {
        return <ChannelNotConnected />;
      }

      return null;
    },
  });
  return null;
};

const CHANNELS_NOT_CONNECTED = 'These channels are not connected';

const ChannelNotConnected: FC = () => {
  const t = useT();
  return (
    <div role="status">
      {t(
        'agent_channel_not_connected',
        'That channel is not connected any more, so the editor did not open. Pick one of your channels and ask again.'
      )}
    </div>
  );
};

const OpenModal: FC<{
  respond: (value: any) => void;
  args: {
    list: {
      integrationId: string;
      date: string;
      settings?: Record<string, any>;
      posts: { content: string; attachments: { id: string; path: string }[] }[];
    }[];
  };
}> = ({ args, respond }) => {
  const t = useT();
  const modals = useModals();
  const { properties } = useContext(PropertiesContext);
  // The channel comes from the organisation's list, not from what is ticked
  // in the side panel: on a phone the panel is hidden, and with nothing
  // ticked the editor never opened ("Opening the editor…" for good).
  const { data: allChannels } = useIntegrationList();
  const [missing, setMissing] = useState<string[]>([]);
  const started = useRef(false);
  const startModal = useCallback(async (channels: any[]) => {
    const notFound: string[] = [];
    for (const integration of args.list) {
      const channel = channels.find((p) => p.id === integration.integrationId);
      if (!channel) {
        notFound.push(integration.integrationId);
        continue;
      }
      await new Promise((res) => {
        const group = makeId(10);
        modals.openModal({
          id: 'add-edit-modal',
          ariaLabel: 'Post editor',
          closeOnClickOutside: false,
          removeLayout: true,
          closeOnEscape: false,
          withCloseButton: false,
          askClose: true,
          // Full screen like every other place that opens the editor: at
          // "80%" its middle got no height and only the header and the
          // button bar showed.
          fullScreen: true,
          title: ``,
          classNames: {
            modal: 'w-[100%] max-w-[1400px] text-textColor',
          },
          children: (
            <ExistingDataContextProvider
              value={{
                group,
                // Not saved until the customer saves it: nothing to delete.
                unsaved: true,
                integration: integration.integrationId,
                integrationPicture: channel.picture || '',
                settings: integration.settings || {},
                posts: integration.posts.map((p) => ({
                  approvedSubmitForOrder: 'NO',
                  content: p.content,
                  createdAt: new Date().toISOString(),
                  state: 'DRAFT',
                  id: makeId(10),
                  settings: JSON.stringify(integration.settings || {}),
                  group,
                  integrationId: integration.integrationId,
                  integration: channel,
                  publishDate: dayjs.utc(integration.date).toISOString(),
                  image: p.attachments.map((a) => ({
                    id: a.id,
                    path: a.path,
                  })),
                })),
              }}
            >
              <AddEditModal
                date={fromUtc(integration.date)}
                allIntegrations={channels}
                integrations={[channel]}
                onlyValues={integration.posts.map((p) => ({
                  content: p.content,
                  id: makeId(10),
                  settings: integration.settings || {},
                  image: p.attachments.map((a) => ({
                    id: a.id,
                    path: a.path,
                  })),
                }))}
                reopenModal={() => {}}
                mutate={() => res(true)}
              />
            </ExistingDataContextProvider>
          ),
        });
      });
    }

    if (notFound.length) {
      setMissing(notFound);
      respond(
        `${CHANNELS_NOT_CONNECTED} to this organisation, so no editor was opened for them: ${notFound.join(
          ', '
        )}. Ask the user to pick one of their connected channels.`
      );
      return;
    }
    respond('User scheduled all the posts');
  }, [args, respond]);

  // Once the channel list is in (it usually is: the side panel loads it).
  useEffect(() => {
    if (started.current || allChannels === undefined) {
      return;
    }
    started.current = true;
    startModal(allChannels?.length ? allChannels : properties);
  }, [allChannels]);
  if (missing.length) {
    return <ChannelNotConnected />;
  }
  return (
    // Shown in the chat while the editor is open. It used to print the raw
    // tool arguments as JSON to the user.
    <div onClick={() => respond('continue')}>
      {t('agent_opening_editor', 'Opening the editor…')}
    </div>
  );
};
