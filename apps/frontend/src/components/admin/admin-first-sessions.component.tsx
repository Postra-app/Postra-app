'use client';

import { useCallback, useState } from 'react';
import useSWR from 'swr';
import { clsx } from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { adminSelect } from './admin-ui';

interface Session {
  startedAt: string;
  endedAt: string;
  client: string;
  browser: string | null;
  lastScreen: string | null;
  left: boolean;
  line: string;
}

interface Account {
  organizationId: string;
  organizationName: string | null;
  createdAt: string;
  visits: number;
  sessions: Session[];
}

interface FirstSessions {
  days: number;
  accounts: Account[];
}

const SPANS = [
  { days: 1, label: '24 h' },
  { days: 3, label: '3 days' },
  { days: 7, label: '7 days' },
  { days: 14, label: '14 days' },
];

/** "1 min 5 s" for the length of a visit. */
export const visitLength = (startedAt: string, endedAt: string) => {
  const total = Math.max(
    0,
    Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000)
  );
  const minutes = Math.floor(total / 60);
  return minutes ? `${minutes} min ${total % 60} s` : `${total} s`;
};

/**
 * What each new account did on its first visits: the screens in order, how
 * long each was up, what was done on them and the screen it left from. Only
 * names of screens and features: nothing that was on a screen is recorded.
 */
export const AdminFirstSessionsComponent = () => {
  const fetch = useFetch();
  const t = useT();
  const [days, setDays] = useState(3);

  const load = useCallback(async () => {
    const res = await fetch(`/admin/first-sessions?days=${days}`);
    if (!res.ok) throw new Error('Failed to load the first sessions');
    return res.json() as Promise<FirstSessions>;
  }, [days]);
  const { data, error, isLoading, mutate } = useSWR(
    `/admin/first-sessions-${days}`,
    load,
    { revalidateOnFocus: false }
  );

  return (
    <div
      className="flex flex-col gap-[16px] text-newTextColor"
      data-testid="admin-first-sessions"
    >
      <div className="flex flex-col gap-[4px]">
        <h2 className="text-[20px] font-semibold">
          {t('admin_sessions', 'New accounts, screen by screen')}
        </h2>
        <div className="text-[13px] text-newTextColor/60">
          {t(
            'admin_sessions_note',
            'The first visits of every new account: the screens in order, seconds on each, what was done and the screen it left from. Screen and feature names only.'
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-[12px]">
        <label className="flex flex-col gap-[6px] text-[13px]">
          <span className="text-newTextColor/70">
            {t('admin_sessions_opened', 'Account opened in the last')}
          </span>
          <select
            className={adminSelect}
            value={days}
            aria-label={t('admin_sessions_period', 'New accounts period')}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {SPANS.map((span) => (
              <option key={span.days} value={span.days}>
                {span.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="px-[14px] h-[38px] rounded-[10px] text-[13px] border border-white/10 bg-white/3 hover:bg-white/[0.06] cursor-pointer transition-colors"
          onClick={() => mutate()}
        >
          {t('admin_refresh', 'Refresh')}
        </button>
      </div>

      <div className="border border-white/10 rounded-[12px] overflow-hidden">
        {isLoading && (
          <div className="p-[20px] text-center text-[13px] text-newTextColor/70">
            {t('admin_loading', 'Loading...')}
          </div>
        )}
        {error && (
          <div className="p-[20px] text-center text-[13px] text-red-400">
            {t('admin_sessions_load_failed', 'Failed to load the first sessions.')}
          </div>
        )}
        {!error && !isLoading && !data?.accounts.length && (
          <div className="p-[20px] text-center text-[13px] text-newTextColor/70">
            {t('admin_sessions_empty', 'No account was opened in this period')}
          </div>
        )}
        {(data?.accounts ?? []).map((account) => (
          <div
            key={account.organizationId}
            className="border-b border-white/5 p-[12px] flex flex-col gap-[8px] text-[13px]"
          >
            <div className="flex flex-wrap gap-x-[12px] gap-y-[2px] items-baseline">
              <span className="font-semibold">
                {account.organizationName ?? account.organizationId.slice(0, 8)}
              </span>
              <span className="text-newTextColor/60">
                {t('admin_sessions_opened_at', 'opened')}{' '}
                {new Date(account.createdAt).toLocaleString()}
              </span>
              <span className="text-newTextColor/60 tabular-nums">
                {account.visits} {t('admin_sessions_visits', 'visits')}
              </span>
            </div>
            {!account.sessions.length && (
              <div className="text-newTextColor/60">
                {t('admin_sessions_nothing', 'Nothing recorded after sign-up')}
              </div>
            )}
            {account.sessions.map((session) => (
              <div key={session.startedAt} className="flex flex-col gap-[2px]">
                <div className="text-[12.5px] text-newTextColor/60 flex flex-wrap gap-x-[10px]">
                  <span className="whitespace-nowrap">
                    {new Date(session.startedAt).toLocaleString()}
                  </span>
                  <span className="tabular-nums">
                    {visitLength(session.startedAt, session.endedAt)}
                  </span>
                  <span className="font-mono">{session.browser ?? session.client}</span>
                  <span
                    className={clsx(
                      session.left ? 'text-newTextColor/60' : 'text-amber-300'
                    )}
                  >
                    {t('admin_sessions_last', 'last screen')}: {session.lastScreen ?? '-'}
                  </span>
                </div>
                <div className="font-mono text-[12.5px] leading-[1.6] break-words">
                  {session.line}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
};
