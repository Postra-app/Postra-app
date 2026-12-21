'use client';

import { useCallback, useState } from 'react';
import useSWR from 'swr';
import { clsx } from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { adminSelect } from './admin-ui';

type Stop =
  | 'picked_nothing'
  | 'start_refused'
  | 'left_at_platform'
  | 'declined_at_platform'
  | 'exchange_refused'
  | 'page_not_picked';

interface Attempt {
  organizationId: string;
  organizationName: string | null;
  provider: string | null;
  client: string;
  browser: string | null;
  startedAt: string;
  lastAt: string;
  step: number;
  status: 'ready' | 'stopped' | 'in_progress';
  stop: Stop | null;
  code: string | null;
}

interface Funnel {
  hours: number;
  summary: {
    opened: number;
    picked: number;
    returned: number;
    ready: number;
    inProgress: number;
    stops: Record<Stop, number>;
    unmatched: number;
  };
  attempts: Attempt[];
}

const SPANS = [
  { hours: 24, label: '24 h' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
];

// What the last step means, in the words we use when we talk about it.
export const STOP_LABEL: Record<Stop, string> = {
  picked_nothing: 'Opened Add channel, picked nothing',
  start_refused: 'Refused by us before the platform',
  left_at_platform: "Left on the platform's sign-in page",
  declined_at_platform: 'Cancelled on the platform',
  exchange_refused: 'Came back, connection refused',
  page_not_picked: 'Connected, no page picked',
};

export const whereLabel = (attempt: Pick<Attempt, 'status' | 'stop' | 'step'>) =>
  attempt.status === 'ready'
    ? 'Channel connected'
    : attempt.status === 'in_progress'
    ? attempt.step === 5
      ? 'Picking a page now'
      : attempt.step === 1
      ? 'Looking at the list now'
      : "On the platform's page now"
    : attempt.stop
    ? STOP_LABEL[attempt.stop]
    : '-';

const tone = {
  ready: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  in_progress: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  stopped: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
} as const;

/**
 * Where each attempt to connect a channel stopped, newest first: the account,
 * the platform, the browser it was made in and the last of the six steps.
 * A browser built into another app is marked: the platform asks for a
 * password there, because it does not know the customer in that browser.
 */
export const AdminConnectFunnelComponent = () => {
  const fetch = useFetch();
  const t = useT();
  const [hours, setHours] = useState(168);

  const load = useCallback(async () => {
    const res = await fetch(`/admin/connect-funnel?hours=${hours}`);
    if (!res.ok) throw new Error('Failed to load the connection funnel');
    return res.json() as Promise<Funnel>;
  }, [hours]);
  const { data, error, isLoading, mutate } = useSWR(
    `/admin/connect-funnel-${hours}`,
    load,
    { revalidateOnFocus: false }
  );

  const summary = data?.summary;
  const tiles = summary
    ? [
        [t('admin_funnel_opened', 'Opened or started'), summary.opened],
        [t('admin_funnel_picked', 'Picked a platform'), summary.picked],
        [t('admin_funnel_returned', 'Came back from it'), summary.returned],
        [t('admin_funnel_ready', 'Channel connected'), summary.ready],
        [t('admin_funnel_left', "Left on the platform's page"), summary.stops.left_at_platform],
        [t('admin_funnel_cancelled', 'Cancelled on the platform'), summary.stops.declined_at_platform],
        [t('admin_funnel_nothing', 'Picked nothing'), summary.stops.picked_nothing],
      ]
    : [];

  return (
    <div
      className="flex flex-col gap-[16px] text-newTextColor"
      data-testid="admin-connect-funnel"
    >
      <div className="flex flex-col gap-[4px]">
        <h2 className="text-[20px] font-semibold">
          {t('admin_funnel', 'Channel connection')}
        </h2>
        <div className="text-[13px] text-newTextColor/60">
          {t(
            'admin_funnel_note',
            'Every attempt to connect a channel and the step it stopped at. An attempt with no return for 30 minutes stopped on the platform’s own sign-in page.'
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-[12px]">
        <label className="flex flex-col gap-[6px] text-[13px]">
          <span className="text-newTextColor/70">
            {t('admin_features_period', 'Period')}
          </span>
          <select
            className={adminSelect}
            value={hours}
            aria-label={t('admin_funnel_period', 'Channel connection period')}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {SPANS.map((span) => (
              <option key={span.hours} value={span.hours}>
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

      {!!tiles.length && (
        <div className="flex flex-wrap gap-[10px]">
          {tiles.map(([label, value]) => (
            <div
              key={String(label)}
              className="min-w-[130px] flex-1 border border-white/10 rounded-[12px] p-[12px] bg-white/3"
            >
              <div className="text-[22px] font-semibold tabular-nums">{value}</div>
              <div className="text-[12.5px] text-newTextColor/60">{label}</div>
            </div>
          ))}
        </div>
      )}

      <div className="border border-white/10 rounded-[12px] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="text-left border-b border-white/10 bg-white/3 text-[13px] text-newTextColor/60">
                <th className="p-[12px] font-medium">{t('admin_funnel_account', 'Account')}</th>
                <th className="p-[12px] font-medium">{t('admin_funnel_platform', 'Platform')}</th>
                <th className="p-[12px] font-medium">{t('admin_funnel_where', 'Where it stopped')}</th>
                <th className="p-[12px] font-medium text-right">{t('admin_funnel_step', 'Step')}</th>
                <th className="p-[12px] font-medium">{t('admin_funnel_browser', 'Browser')}</th>
                <th className="p-[12px] font-medium">{t('admin_funnel_last', 'Last step at')}</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && (
                <tr>
                  <td colSpan={6} className="p-[20px] text-center text-[13px] text-newTextColor/70">
                    {t('admin_loading', 'Loading...')}
                  </td>
                </tr>
              )}
              {error && (
                <tr>
                  <td colSpan={6} className="p-[20px] text-center text-[13px] text-red-400">
                    {t('admin_funnel_load_failed', 'Failed to load the connection funnel.')}
                  </td>
                </tr>
              )}
              {!error && !isLoading && !data?.attempts.length && (
                <tr>
                  <td colSpan={6} className="p-[20px] text-center text-[13px] text-newTextColor/70">
                    {t('admin_funnel_empty', 'Nobody tried to connect a channel in this period')}
                  </td>
                </tr>
              )}
              {(data?.attempts ?? []).map((attempt, index) => {
                const inApp = !!attempt.browser?.includes(':in-app-');
                return (
                  <tr
                    key={`${attempt.organizationId}-${attempt.startedAt}-${index}`}
                    className="border-b border-white/5 hover:bg-white/3 transition-colors text-[13px]"
                  >
                    <td className="p-[12px]">
                      {attempt.organizationName ?? attempt.organizationId.slice(0, 8)}
                    </td>
                    <td className="p-[12px] font-mono text-[12.5px]">
                      {attempt.provider ?? '-'}
                    </td>
                    <td className="p-[12px]">
                      <span
                        className={clsx(
                          'inline-block px-[8px] py-[2px] rounded-[8px] border text-[12.5px]',
                          tone[attempt.status]
                        )}
                      >
                        {whereLabel(attempt)}
                      </span>
                      {attempt.code && (
                        <span className="ms-[8px] font-mono text-[12px] text-newTextColor/60">
                          {attempt.code}
                        </span>
                      )}
                    </td>
                    <td className="p-[12px] text-right tabular-nums text-newTextColor/70">
                      {attempt.step} / 6
                    </td>
                    <td
                      className={clsx(
                        'p-[12px] font-mono text-[12.5px]',
                        inApp ? 'text-amber-300' : 'text-newTextColor/70'
                      )}
                    >
                      {attempt.browser ?? attempt.client}
                    </td>
                    <td className="p-[12px] text-newTextColor/70 whitespace-nowrap">
                      {new Date(attempt.lastAt).toLocaleString()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
