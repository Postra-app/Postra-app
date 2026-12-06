'use client';

import { FC, useCallback, useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { isUSCitizen } from '@gitroom/frontend/components/launches/helpers/isuscitizen.utils';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

// The hour after signup before a trial can use AI (AccountAgeGuard). Every AI
// control shows it, with the time it ends, instead of a refusal after a
// click; at that time they unlock without a reload.
export const useAiUnlock = (): { locked: boolean; at: string } => {
  const user = useUser() as { aiUnlocksAt?: string | null } | undefined;
  const unlocksAt = user?.aiUnlocksAt ? dayjs(user.aiUnlocksAt) : null;
  const [now, setNow] = useState(() => Date.now());
  const left = unlocksAt ? unlocksAt.valueOf() - now : 0;

  useEffect(() => {
    if (left <= 0) return;
    // setTimeout holds at most ~24.8 days; the hour is far below that.
    const timer = setTimeout(() => setNow(Date.now()), left + 500);
    return () => clearTimeout(timer);
  }, [left]);

  return {
    locked: left > 0,
    at: unlocksAt ? unlocksAt.format(isUSCitizen() ? 'h:mm A' : 'HH:mm') : '',
  };
};

// For a click handler: while the hour runs, say when AI unlocks and stop
// (returns true); no window opens and nothing is sent to be refused.
export const useAiGate = () => {
  const { locked, at } = useAiUnlock();
  const toaster = useToaster();
  const t = useT();
  return useCallback(() => {
    if (!locked) return false;
    toaster.show(
      t('ai_unlocks_at', 'AI tools unlock at {{time}}, one hour after signup.', {
        time: at,
      }),
      'warning'
    );
    return true;
  }, [locked, at, toaster, t]);
};

export const LockIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="3" y="7" width="10" height="7" rx="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </svg>
);

// Inside an AI button: a lock and the time the hour ends. Screen readers hear
// ", unlocks at 08:27" after the button's own name. Nothing once unlocked.
export const AiLockBadge: FC<{ className?: string }> = ({ className }) => {
  const { locked, at } = useAiUnlock();
  const t = useT();
  if (!locked) return null;
  return (
    <span
      data-testid="ai-lock"
      className={`inline-flex items-center gap-[2px] text-[10px] opacity-80 ${className || ''}`}
    >
      <LockIcon />
      <span aria-hidden="true">{at}</span>
      <span className="sr-only">
        {t('ai_unlocks_at_short', ', unlocks at {{time}}', { time: at })}
      </span>
    </span>
  );
};

// At the top of a panel of AI tools (Studio): one line with the lock and the
// time, above controls that would otherwise each say it.
export const AiLockNotice: FC<{ className?: string }> = ({ className }) => {
  const { locked, at } = useAiUnlock();
  const t = useT();
  if (!locked) return null;
  return (
    <p
      data-testid="ai-lock"
      role="note"
      className={`flex items-center gap-[6px] rounded-md bg-forth/10 border border-forth/30 px-2 py-1.5 text-[11px] leading-snug text-textColor/80 ${className || ''}`}
    >
      <LockIcon />
      {t('ai_unlocks_at', 'AI tools unlock at {{time}}, one hour after signup.', {
        time: at,
      })}
    </p>
  );
};
