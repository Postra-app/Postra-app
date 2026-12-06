'use client';

import { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { isUSCitizen } from '@gitroom/frontend/components/launches/helpers/isuscitizen.utils';

// The hour after signup before a trial can use AI (AccountAgeGuard). The
// buttons show it, with the time it ends, instead of a refusal after a click;
// at that time they unlock without a reload.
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
