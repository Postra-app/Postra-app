import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  useCopilotChatInternal,
  useCopilotContext,
  useCopilotReadable,
} from '@copilotkit/react-core';
import { useParams } from 'next/navigation';
import { useAgentThreads } from '@gitroom/frontend/components/agents/use.agent.threads';
import AutoResizingTextarea from '@gitroom/frontend/components/agents/agent.textarea';
import { useAiGate } from '@gitroom/frontend/components/ai/use-ai-unlock';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useDictation } from '@gitroom/frontend/components/ai/use-dictation';
import {
  DictationButton,
  DictationStatus,
} from '@gitroom/frontend/components/ai/dictation';
import { useChatContext, InputProps } from '@copilotkit/react-ui';
const MAX_NEWLINES = 6;

export const Input = ({
  inProgress,
  onSend,
  chatReady = false,
  isVisible = false,
  onStop,
  onUpload,
  hideStopButton = false,
  onChange,
  placeholder,
}: InputProps & {
  onChange: (value: string) => void;
  placeholder?: string;
}) => {
  const t = useT();
  const context = useChatContext();
  const copilotContext = useCopilotContext();
  const showPoweredBy = !copilotContext.copilotApiConfig?.publicApiKey;

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleDivClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;

    // If the user clicked a button or inside a button, don't focus the textarea
    if (target.closest('button')) return;

    // If the user clicked the textarea, do nothing (it's already focused)
    if (target.tagName === 'TEXTAREA') return;

    // Otherwise, focus the textarea
    textareaRef.current?.focus();
  };

  const [text, setText] = useState('');
  const write = (next: string) => {
    onChange(next);
    setText(next);
    // Only what was in the box at Enter may go out by itself: an edit after
    // it cancels the waiting send.
    setQueued(false);
  };
  const dictation = useDictation(text, write);
  const aiLocked = useAiGate();
  // An open interrupt waits for its own answer, not a new message.
  const { interrupt, isAvailable, messages } = useCopilotChatInternal();
  // A message sent before the chat had connected to its thread was lost
  // without a word (no run reached the server) and the box was cleared anyway.
  // Keep it and send it once the chat is connected. Should connecting never
  // finish, send after 15 s as before rather than leave the box stuck.
  const [queued, setQueued] = useState(false);
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedLong(true), 15_000);
    return () => clearTimeout(timer);
  }, []);
  // Available is said by every opening of the thread, also by one that the next
  // opening has cut short, so it can come before the history. A question in
  // that gap took the place of the opening, and the chat stayed without its
  // history until a reload. So a chat from the list is open once its messages
  // are there; a new one has an id of its own too, but is not on the list.
  const { id } = useParams<{ id: string }>();
  const { data: list, error: noList } = useAgentThreads();
  const isNew = !!noList || (!!list && !list.threads?.some((p) => p.id === id));
  const opened = isAvailable && (isNew || messages.length > 0);
  // The next opening clears the messages for a moment, so the sign has to hold.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!opened) {
      setSettled(false);
      return;
    }
    if (settled || inProgress) return;
    const timer = setTimeout(() => setSettled(true), 250);
    return () => clearTimeout(timer);
  }, [opened, inProgress, settled]);
  const ready = chatReady && (settled || waitedLong);
  // Connecting to the thread marks the agent as running too, so Enter in
  // that moment (straight after the page opens) was ignored and the text
  // never went out. A message sent while the chat is busy waits its turn.
  const send = () => {
    // The hour after signup: say when AI unlocks, keep the text for later.
    if (!text.trim() || interrupt || aiLocked()) return;
    // What is in the box goes out; a word still being recognised does not.
    dictation.cancel();
    if (inProgress || !ready) {
      setQueued(true);
      return;
    }
    setQueued(false);
    onSend(text);
    setText('');

    // On a phone the keyboard covered all but a strip of the answer: there
    // the field lets go of it. With a mouse the cursor stays for the next
    // message.
    if (window.matchMedia?.('(pointer: coarse)').matches) {
      textareaRef.current?.blur();
      return;
    }
    textareaRef.current?.focus();
  };

  useEffect(() => {
    if (queued && ready && !inProgress && text.trim()) {
      send();
    }
  }, [queued, ready, inProgress]);

  const isInProgress = inProgress;
  const buttonIcon =
    isInProgress && !hideStopButton
      ? context.icons.stopIcon
      : context.icons.sendIcon;

  const canSend = useMemo(() => {
    return !isInProgress && text.trim().length > 0 && !interrupt;
  }, [interrupt, isInProgress, text]);

  const canStop = useMemo(() => {
    return isInProgress && !hideStopButton;
  }, [isInProgress, hideStopButton]);

  const sendDisabled = !canSend && !canStop;

  return (
    <div
      className={`copilotKitInputContainer ${
        showPoweredBy ? 'poweredByContainer' : ''
      }`}
    >
      <div className="copilotKitInput" onClick={handleDivClick}>
        <AutoResizingTextarea
          ref={textareaRef}
          placeholder={placeholder || context.labels.placeholder}
          autoFocus={false}
          maxRows={MAX_NEWLINES}
          value={text}
          onChange={(event) => {
            // Typing takes over: speech would overwrite the correction.
            dictation.cancel();
            write(event.target.value);
          }}
          onKeyDown={(event) => {
            // Asked of the event, not kept in state: a redraw when composing
            // ends comes before Firefox reports the new text, and lost it.
            // 229 is Safari's Enter that only confirms the composed letters.
            const composing =
              event.nativeEvent.isComposing || event.keyCode === 229;
            if (event.key === 'Enter' && !event.shiftKey && !composing) {
              event.preventDefault();
              send();
            }
          }}
        />
        <DictationStatus dictation={dictation} className="py-[6px]" />
        <div className="copilotKitInputControls">
          {onUpload && (
            <button onClick={onUpload} className="copilotKitInputControlButton">
              {context.icons.uploadIcon}
            </button>
          )}

          <div style={{ flexGrow: 1 }} />
          <DictationButton
            dictation={dictation}
            className="copilotKitInputControlButton"
          />
          <button
            disabled={sendDisabled}
            onClick={isInProgress && !hideStopButton ? onStop : send}
            data-copilotkit-in-progress={inProgress}
            data-copilotkit-ready={ready}
            aria-label={
              canStop
                ? t('assistant_stop', 'Stop the answer')
                : t('assistant_send', 'Send')
            }
            data-test-id={
              inProgress
                ? 'copilot-chat-request-in-progress'
                : 'copilot-chat-ready'
            }
            className="copilotKitInputControlButton"
          >
            {buttonIcon}
          </button>
        </div>
      </div>
    </div>
  );
};
