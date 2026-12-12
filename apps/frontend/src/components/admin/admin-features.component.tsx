'use client';

import { Fragment, useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';
import { clsx } from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { adminInput, adminSelect } from './admin-ui';

interface FeatureRow {
  feature: string;
  ok: number;
  rejected: number;
  failed: number;
  organizations: number;
  p50Ms: number | null;
  p95Ms: number | null;
  lastFailedAt: string | null;
  lastFailedCode: string | null;
  failuresOnly: boolean;
}

interface FeatureEventItem {
  id: string;
  createdAt: string;
  feature: string;
  outcome: 'ok' | 'rejected' | 'failed';
  code: string | null;
  durationMs: number | null;
  client: string;
  source: string;
  provider: string | null;
  organizationId: string | null;
  organizationName: string | null;
  traceId: string | null;
  traceUrl: string | null;
}

const SPANS = [
  { hours: 1, label: '1 h' },
  { hours: 24, label: '24 h' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
];

const ms = (value: number | null) =>
  value === null
    ? '-'
    : value >= 10_000
    ? `${(value / 1000).toFixed(0)} s`
    : value >= 1000
    ? `${(value / 1000).toFixed(1)} s`
    : `${value} ms`;

const successRate = (row: FeatureRow) => {
  const total = row.ok + row.rejected + row.failed;
  // Reads are recorded only when they fail, so their rows have no rate. A
  // feature recorded on every use with no success shows 0%: it did not work.
  if (!total || row.failuresOnly) return null;
  return Math.round((row.ok / total) * 1000) / 10;
};

const outcomeTone = {
  ok: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  rejected: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  failed: 'bg-red-500/20 text-red-300 border-red-500/30',
} as const;

const PAGE_SIZE = 25;

const FeatureEvents = ({
  feature,
  hours,
}: {
  feature: string;
  hours: number;
}) => {
  const fetch = useFetch();
  const t = useT();
  const [outcome, setOutcome] = useState('failed');
  // Pages of PAGE_SIZE, newest first; page 0 is the newest.
  const [page, setPage] = useState(0);
  const load = useCallback(async () => {
    const params = new URLSearchParams({
      feature,
      hours: String(hours),
      limit: String(PAGE_SIZE),
      page: String(page),
      ...(outcome ? { outcome } : {}),
    });
    const res = await fetch(`/admin/feature-events?${params.toString()}`);
    if (!res.ok) throw new Error('Failed to load the uses');
    return res.json() as Promise<{ items: FeatureEventItem[]; total: number }>;
  }, [feature, hours, outcome, page]);
  const { data, error, isLoading } = useSWR(
    `/admin/feature-events-${feature}-${hours}-${outcome}-${page}`,
    load,
    { revalidateOnFocus: false }
  );
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div className="flex flex-col gap-[10px] p-[14px] bg-black/20">
      <div className="flex items-center gap-[10px] text-[13px]">
        <span id={`outcome-${feature}`} className="text-newTextColor/70">
          {t('admin_features_show', 'Show')}
        </span>
        <select
          aria-labelledby={`outcome-${feature}`}
          className={adminSelect}
          value={outcome}
          onChange={(e) => {
            setOutcome(e.target.value);
            setPage(0);
          }}
        >
          <option value="failed">{t('admin_features_failed', 'Failed')}</option>
          <option value="rejected">
            {t('admin_features_rejected', 'Rejected')}
          </option>
          <option value="ok">{t('admin_features_ok', 'Worked')}</option>
          <option value="">{t('admin_features_all', 'All')}</option>
        </select>
        {data && (
          <span className="text-newTextColor/60">
            {data.items.length} / {data.total}
          </span>
        )}
        {data && pages > 1 && (
          <div className="flex items-center gap-[6px] ms-auto">
            <button
              type="button"
              className="px-[10px] h-[30px] rounded-[8px] border border-white/10 bg-white/3 hover:bg-white/[0.06] cursor-pointer disabled:opacity-40 disabled:cursor-default"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              {t('admin_features_newer', 'Newer')}
            </button>
            <span className="text-newTextColor/60">
              {page + 1} / {pages}
            </span>
            <button
              type="button"
              className="px-[10px] h-[30px] rounded-[8px] border border-white/10 bg-white/3 hover:bg-white/[0.06] cursor-pointer disabled:opacity-40 disabled:cursor-default"
              disabled={page + 1 >= pages}
              onClick={() => setPage(page + 1)}
            >
              {t('admin_features_older', 'Older')}
            </button>
          </div>
        )}
      </div>
      {isLoading && (
        <div className="text-[13px] text-newTextColor/70">
          {t('admin_loading', 'Loading...')}
        </div>
      )}
      {error && (
        <div className="text-[13px] text-red-400">
          {t('admin_features_events_failed', 'Failed to load the uses.')}
        </div>
      )}
      {data && !data.items.length && (
        <div className="text-[13px] text-newTextColor/70">
          {t('admin_features_no_events', 'None in this period.')}
        </div>
      )}
      {!!data?.items.length && (
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="text-left text-newTextColor/60">
              <th className="p-[6px] font-medium">{t('admin_audit_when', 'When')}</th>
              <th className="p-[6px] font-medium">{t('admin_features_outcome', 'Outcome')}</th>
              <th className="p-[6px] font-medium">{t('admin_features_code', 'Code')}</th>
              <th className="p-[6px] font-medium">{t('admin_organization', 'Organization')}</th>
              <th className="p-[6px] font-medium">{t('admin_features_client', 'Client')}</th>
              <th className="p-[6px] font-medium">{t('admin_features_platform', 'Platform')}</th>
              <th className="p-[6px] font-medium">{t('admin_features_took', 'Took')}</th>
              <th className="p-[6px] font-medium">{t('admin_features_trace', 'Trace')}</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.id} className="border-t border-white/5">
                <td className="p-[6px] whitespace-nowrap text-newTextColor/70">
                  {new Date(item.createdAt).toLocaleString()}
                </td>
                <td className="p-[6px]">
                  <span
                    className={clsx(
                      'inline-block px-[7px] py-[1px] rounded-[6px] border text-[11px]',
                      outcomeTone[item.outcome]
                    )}
                  >
                    {item.outcome}
                  </span>
                </td>
                <td className="p-[6px] font-mono">{item.code ?? '-'}</td>
                <td className="p-[6px] text-newTextColor/70">
                  {item.organizationName ?? item.organizationId ?? '-'}
                </td>
                <td className="p-[6px] text-newTextColor/70">
                  {item.client}
                  {item.source === 'browser'
                    ? ' · browser'
                    : item.source === 'device'
                    ? ' · device'
                    : ''}
                </td>
                <td className="p-[6px] text-newTextColor/70">
                  {item.provider ?? '-'}
                </td>
                <td className="p-[6px] text-newTextColor/70">
                  {ms(item.durationMs)}
                </td>
                <td className="p-[6px] font-mono">
                  {item.traceUrl ? (
                    <a
                      className="text-[#38bdf8] underline"
                      href={item.traceUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      {item.traceId!.slice(0, 8)}
                    </a>
                  ) : (
                    item.traceId?.slice(0, 8) ?? '-'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

/**
 * Whether what customers use works. Every catalogued route, the publish of
 * each post, the AI video jobs, the assistant's tools and the steps that end
 * in the browser record one row per use; this tab reads them back per
 * feature, failures first, and opens the uses behind a row with their trace.
 */
export const AdminFeaturesComponent = () => {
  const fetch = useFetch();
  const t = useT();
  const [hours, setHours] = useState(24);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/admin/feature-health?hours=${hours}`);
    if (!res.ok) throw new Error('Failed to load feature health');
    return res.json() as Promise<{ hours: number; features: FeatureRow[] }>;
  }, [hours]);
  const { data, error, isLoading, mutate } = useSWR(
    `/admin/feature-health-${hours}`,
    load,
    { revalidateOnFocus: false }
  );

  const rows = useMemo(
    () =>
      (data?.features ?? []).filter((row) =>
        row.feature.toLowerCase().includes(filter.trim().toLowerCase())
      ),
    [data, filter]
  );
  const failing = rows.filter((r) => r.failed > 0).length;

  return (
    <div className="flex flex-col gap-[20px] text-newTextColor">
      <div className="flex flex-col gap-[4px]">
        <h2 className="text-[20px] font-semibold">
          {t('admin_features', 'Features')}
        </h2>
        <div className="text-[13px] text-newTextColor/60">
          {t(
            'admin_features_note',
            'Each use of a feature by a customer and whether it worked. Reads (opening the calendar, a list) are recorded only when they fail.'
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
            onChange={(e) => {
              setHours(Number(e.target.value));
              setOpen(null);
            }}
          >
            {SPANS.map((span) => (
              <option key={span.hours} value={span.hours}>
                {span.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-[6px] text-[13px]">
          <span className="text-newTextColor/70">
            {t('admin_features_find', 'Feature')}
          </span>
          <input
            className={adminInput}
            placeholder="studio. composer. publish."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="px-[14px] h-[38px] rounded-[10px] text-[13px] border border-white/10 bg-white/3 hover:bg-white/[0.06] cursor-pointer transition-colors"
          onClick={() => mutate()}
        >
          {t('admin_refresh', 'Refresh')}
        </button>
        {data && (
          <div
            className={clsx(
              'text-[13px] h-[38px] flex items-center',
              failing ? 'text-red-300' : 'text-emerald-300'
            )}
          >
            {failing
              ? t('admin_features_failing', '{{count}} features failed in this period', {
                  count: failing,
                })
              : t('admin_features_none_failing', 'No feature failed in this period')}
          </div>
        )}
      </div>

      <div className="border border-white/10 rounded-[12px] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="text-left border-b border-white/10 bg-white/3 text-[13px] text-newTextColor/60">
                <th className="p-[12px] font-medium">{t('admin_features_find', 'Feature')}</th>
                <th className="p-[12px] font-medium text-right">{t('admin_features_failed', 'Failed')}</th>
                <th className="p-[12px] font-medium text-right">{t('admin_features_rejected', 'Rejected')}</th>
                <th className="p-[12px] font-medium text-right">{t('admin_features_ok', 'Worked')}</th>
                <th className="p-[12px] font-medium text-right">{t('admin_features_success', 'Success')}</th>
                <th className="p-[12px] font-medium text-right">{t('admin_features_orgs', 'Organizations')}</th>
                <th className="p-[12px] font-medium text-right">p50</th>
                <th className="p-[12px] font-medium text-right">p95</th>
                <th className="p-[12px] font-medium">{t('admin_features_last_failure', 'Last failure')}</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && (
                <tr>
                  <td colSpan={9} className="p-[20px] text-center text-[13px] text-newTextColor/70">
                    {t('admin_loading', 'Loading...')}
                  </td>
                </tr>
              )}
              {error && (
                <tr>
                  <td colSpan={9} className="p-[20px] text-center text-[13px] text-red-400">
                    {t('admin_features_load_failed', 'Failed to load feature health.')}
                  </td>
                </tr>
              )}
              {!error && !isLoading && !rows.length && (
                <tr>
                  <td colSpan={9} className="p-[20px] text-center text-[13px] text-newTextColor/70">
                    {t('admin_features_empty', 'No feature was used in this period')}
                  </td>
                </tr>
              )}
              {rows.map((row) => {
                const rate = successRate(row);
                return (
                  <Fragment key={row.feature}>
                    <tr
                      className={clsx(
                        'border-b border-white/5 hover:bg-white/3 transition-colors text-[13px]',
                        open === row.feature && 'bg-white/3'
                      )}
                    >
                      <td className="p-[12px] font-mono text-[12.5px]">
                        <button
                          type="button"
                          aria-expanded={open === row.feature}
                          className="flex items-center gap-[6px] cursor-pointer text-left hover:underline"
                          onClick={() =>
                            setOpen(open === row.feature ? null : row.feature)
                          }
                        >
                          <span aria-hidden="true">
                            {open === row.feature ? '▾' : '▸'}
                          </span>
                          {row.feature}
                        </button>
                      </td>
                      <td className={clsx('p-[12px] text-right', row.failed && 'text-red-300 font-semibold')}>
                        {row.failed}
                      </td>
                      <td className={clsx('p-[12px] text-right', row.rejected && 'text-amber-300')}>
                        {row.rejected}
                      </td>
                      <td className="p-[12px] text-right">{row.ok}</td>
                      <td className="p-[12px] text-right text-newTextColor/70">
                        {rate === null ? '-' : `${rate}%`}
                      </td>
                      <td className="p-[12px] text-right text-newTextColor/70">{row.organizations}</td>
                      <td className="p-[12px] text-right text-newTextColor/70">{ms(row.p50Ms)}</td>
                      <td className="p-[12px] text-right text-newTextColor/70">{ms(row.p95Ms)}</td>
                      <td className="p-[12px] text-newTextColor/70 whitespace-nowrap">
                        {row.lastFailedAt
                          ? `${new Date(row.lastFailedAt).toLocaleString()} · ${row.lastFailedCode ?? '-'}`
                          : '-'}
                      </td>
                    </tr>
                    {open === row.feature && (
                      <tr>
                        <td colSpan={9} className="p-0">
                          <FeatureEvents feature={row.feature} hours={hours} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
