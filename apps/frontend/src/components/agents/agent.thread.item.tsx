'use client';

import { FC, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';

export type AgentThread = { id: string; title?: string | null; createdAt?: string };

// An untitled chat was a link with no name to a screen reader: until its
// first answer names it, the list shows when it started.
export const threadLabel = (p: AgentThread) =>
  p.title ||
  (p.createdAt
    ? new Date(p.createdAt).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : p.id.slice(0, 8));

export const TITLE_MAX = 100;

// One chat in the list, with a pencil to give it a name of the customer's
// own, so a chat can be found again among many. Enter or leaving the field
// saves, Escape keeps the old name.
export const AgentThreadItem: FC<{
  thread: AgentThread;
  active: boolean;
  className: string;
  onSaved: () => void;
  onOpen?: () => void;
}> = ({ thread, active, className, onSaved, onOpen }) => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    }
  }, [editing]);

  const start = () => {
    done.current = false;
    setValue(thread.title || '');
    setEditing(true);
  };

  const finish = async (save: boolean) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    const title = value.trim();
    if (!save || !title || title === (thread.title || '')) return;
    const res = await fetch(`/copilot/${thread.id}/title`, {
      method: 'PUT',
      body: JSON.stringify({ title }),
    });
    if (!res.ok) {
      toaster.show(t('chat_rename_failed', 'Could not rename the chat'), 'warning');
      return;
    }
    onSaved();
  };

  if (editing) {
    return (
      <input
        ref={input}
        value={value}
        maxLength={TITLE_MAX}
        aria-label={t('chat_name', 'Chat name')}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            finish(false);
          }
        }}
        onBlur={() => finish(true)}
        className={clsx(
          className,
          'w-full shrink-0 bg-white/[0.06] border-sky-300/30 text-textColor outline-hidden'
        )}
      />
    );
  }

  return (
    <div className="group/thread relative flex shrink-0 items-center">
      <Link
        href={`/agents/${thread.id}`}
        onClick={onOpen}
        className={clsx(className, 'flex-1 min-w-0 pe-[36px]')}
      >
        {threadLabel(thread)}
      </Link>
      <button
        type="button"
        onClick={start}
        aria-label={t('rename_chat', 'Rename chat')}
        title={t('rename_chat', 'Rename chat')}
        className={clsx(
          'absolute inset-e-[6px] w-[28px] h-[28px] flex items-center justify-center rounded-[8px] text-textColor/60 hover:text-textColor hover:bg-white/[0.08] cursor-pointer',
          active
            ? 'opacity-100'
            : 'opacity-0 group-hover/thread:opacity-100 focus:opacity-100 phone:opacity-100'
        )}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M11.3 2.3a1.4 1.4 0 0 1 2 2L5.6 12l-2.8.8.8-2.8 7.7-7.7Z"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  );
};
