'use client';

import { useCallback, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { planLabel } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { AdminButton, withReason } from './admin-ui';

type Kind = 'PAID' | 'TRIAL' | 'FREE' | 'INTERNAL';

interface MonthRow {
  id: string;
  organizationId: string | null;
  name: string | null;
  kind: Kind;
  plan: string | null;
  incomePence: number;
  refundedPence: number;
  feePence: number;
  paysPence: number;
  aiTextUsd: number;
  aiImagesUsd: number;
  aiVideosUsd: number;
  xPosts: number;
  xUsd: number;
  storageMb: number;
  usdPerGbp: number;
  leftPence: number;
}

interface MonthReport {
  month: string;
  months: string[];
  usdPerGbp: number;
  threshold: number;
  freeLimitGbp: number;
  fixedCostsGbp: number | null;
  updatedAt: string | null;
  closedAt: string | null;
  otherAiUsd: number;
  rows: MonthRow[];
}

const KIND_LABEL: Record<Kind, string> = {
  PAID: 'Pays',
  TRIAL: 'Trial',
  FREE: 'Free',
  INTERNAL: 'Ours',
};

const money = (pounds: number) =>
  `${pounds < 0 ? '-' : ''}£${Math.abs(pounds).toFixed(2)}`;
const aiGbp = (r: MonthRow) =>
  (r.aiTextUsd + r.aiImagesUsd + r.aiVideosUsd) / r.usdPerGbp;
const sum = (rows: MonthRow[], of: (r: MonthRow) => number) =>
  rows.reduce((s, r) => s + of(r), 0);

const Card = ({ label, value, note }: { label: string; value: string; note?: string }) => (
  <div className="bg-white/3 border border-white/10 rounded-[12px] p-[16px]">
    <div className="text-[12px] opacity-70">{label}</div>
    <div className="text-[26px] font-semibold mt-[4px]">{value}</div>
    {note && <div className="text-[12px] opacity-70 mt-[2px]">{note}</div>}
  </div>
);

export const AdminCostMarginComponent = () => {
  const fetch = useFetch();
  const t = useT();
  const toaster = useToaster();
  const [month, setMonth] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const { data, isLoading, error, mutate } = useSWR<MonthReport>(
    `/admin/customer-months${month ? `?month=${month}` : ''}`,
    useCallback(
      async (url: string) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error('Failed to load cost and margin');
        return res.json();
      },
      [fetch]
    ),
    { revalidateOnFocus: false, keepPreviousData: true }
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch('/admin/customer-months/refresh', { method: 'POST' });
      if (!res.ok) {
        toaster.show(await withReason(res, 'Could not work the month out again'), 'warning');
        return;
      }
      await mutate();
    } finally {
      setRefreshing(false);
    }
  }, [fetch, mutate, toaster]);

  const rows = data?.rows ?? [];
  const paying = rows.filter((r) => r.kind === 'PAID' && r.paysPence > 0);
  const others = rows.filter((r) => r.kind === 'FREE' || r.kind === 'TRIAL');
  const left = sum(rows, (r) => r.leftPence) / 100 - (data ? data.otherAiUsd / data.usdPerGbp : 0);
  const perPaying = paying.length ? sum(paying, (r) => r.leftPence) / 100 / paying.length : 0;
  const fixed = data?.fixedCostsGbp;
  const months = data ? [...new Set([data.month, ...data.months])].sort().reverse() : [];

  return (
    <div className="flex flex-col gap-[20px] text-newTextColor">
      <div className="flex items-start justify-between flex-wrap gap-[8px]">
        <div>
          <h2 className="text-[22px] font-semibold">{t('admin_cost_margin', 'Cost & margin')}</h2>
          <p className="text-[13px] opacity-70 mt-[4px]">
            {data?.closedAt
              ? 'This month is closed: its numbers no longer change.'
              : data?.updatedAt
              ? `Month so far, worked out ${new Date(data.updatedAt).toLocaleString()}.`
              : 'What each customer pays and what it costs.'}
          </p>
        </div>
        <div className="flex gap-[8px] items-center">
          <select
            aria-label="Month"
            className="h-[38px] rounded-[10px] px-[12px] bg-[#131a2b] border border-white/15 text-[13px]"
            value={data?.month ?? ''}
            onChange={(e) => setMonth(e.target.value)}
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <AdminButton secondary loading={refreshing} onClick={refresh}>
            Work out again
          </AdminButton>
        </div>
      </div>

      {error ? (
        <div className="text-red-400" role="alert">
          Failed to load cost and margin.
        </div>
      ) : isLoading || !data ? (
        <div className="flex items-center justify-center py-[40px] opacity-70">Loading...</div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[12px]">
            <Card
              label="Paying customers"
              value={String(paying.length)}
              note={`${money(perPaying)} left from each on average`}
            />
            <Card
              label="Paid, after fees"
              value={money(sum(rows, (r) => r.incomePence - r.feePence) / 100)}
              note={`Fees ${money(sum(rows, (r) => r.feePence) / 100)}`}
            />
            <Card
              label="AI of free and trial accounts"
              value={money(sum(others, aiGbp))}
              note={`${others.length} account${others.length === 1 ? '' : 's'}`}
            />
            <Card
              label="Left before fixed costs"
              value={money(left)}
              note={
                fixed
                  ? `Fixed costs ${money(fixed)}${
                      perPaying > 0 ? `, covered by ${Math.ceil(fixed / perPaying)} paying customers` : ''
                    }`
                  : 'Servers and other fixed costs not included'
              }
            />
          </div>

          <div
            className="bg-white/3 border border-white/10 rounded-[12px] overflow-x-auto"
            role="region"
            aria-label="Customers"
            tabIndex={0}
          >
            <table className="w-full text-[13px] border-collapse">
              <caption className="sr-only">Customers, the least left first</caption>
              <thead>
                <tr className="text-[11px] uppercase text-left border-b border-white/10 [&>th]:px-[9px] [&>th]:py-[10px] [&>th]:font-medium [&>th]:whitespace-nowrap">
                  <th scope="col">Organization</th>
                  <th scope="col">Account</th>
                  <th scope="col" className="text-right">Left</th>
                  <th scope="col" className="text-right">Paid</th>
                  <th scope="col" className="text-right">Fee</th>
                  <th scope="col" className="text-right">AI total</th>
                  <th scope="col" className="text-right">AI of payment</th>
                  <th scope="col" className="text-right">AI texts</th>
                  <th scope="col" className="text-right">AI images</th>
                  <th scope="col" className="text-right">AI videos</th>
                  <th scope="col" className="text-right">X posts</th>
                  <th scope="col" className="text-right">Files</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const ai = aiGbp(r);
                  const share = r.paysPence > 0 ? (ai * 100) / r.paysPence : null;
                  const look =
                    r.kind !== 'INTERNAL' &&
                    (share === null ? ai >= data.freeLimitGbp : share >= data.threshold);
                  return (
                    <tr
                      key={r.id}
                      className="border-b border-white/10 last:border-b-0 [&>td]:px-[9px] [&>td]:py-[10px] [&>td]:whitespace-nowrap"
                    >
                      <td className="max-w-[240px] truncate" title={r.name ?? undefined}>
                        {r.name ?? <span className="opacity-70">Deleted organization</span>}
                      </td>
                      <td>
                        {KIND_LABEL[r.kind]}
                        {r.plan ? ` · ${planLabel(r.plan)}` : ''}
                      </td>
                      <td
                        className={clsx(
                          'text-right font-semibold',
                          r.leftPence < 0 ? 'text-red-300' : 'text-emerald-300'
                        )}
                      >
                        {money(r.leftPence / 100)}
                      </td>
                      <td className="text-right">
                        {money(r.incomePence / 100)}
                        {r.refundedPence > 0 && (
                          <span className="block text-[11px] opacity-70">
                            {money(r.refundedPence / 100)} refunded
                          </span>
                        )}
                      </td>
                      <td className="text-right">{money(r.feePence / 100)}</td>
                      <td className={clsx('text-right', look && 'text-amber-300 font-semibold')}>
                        {money(ai)}
                      </td>
                      <td className={clsx('text-right', look && 'text-amber-300 font-semibold')}>
                        {share === null ? '-' : `${Math.round(share * 100)}%`}
                      </td>
                      <td className="text-right">{money(r.aiTextUsd / r.usdPerGbp)}</td>
                      <td className="text-right">{money(r.aiImagesUsd / r.usdPerGbp)}</td>
                      <td className="text-right">{money(r.aiVideosUsd / r.usdPerGbp)}</td>
                      <td className="text-right">
                        {r.xPosts ? `${r.xPosts} · ${money(r.xUsd / r.usdPerGbp)}` : '-'}
                      </td>
                      <td className="text-right">{r.storageMb.toLocaleString()} MB</td>
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr>
                    <td colSpan={12} className="px-[12px] py-[16px] opacity-70">
                      Nothing recorded for this month yet. The daily run fills it in, or use “Work out again”.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <p className="text-[12px] opacity-70 max-w-[820px]">
            AI is the use we record, at the prices in the code, at ${data.usdPerGbp} to £1. Highlighted: AI over{' '}
            {Math.round(data.threshold * 100)}% of what the customer pays, or over {money(data.freeLimitGbp)} for an
            account that pays nothing; administrators get one mail and nobody is blocked. A yearly plan counts a
            twelfth a month. App Store plans are worked out from the price, less VAT and Apple&apos;s 15%.
            {data.otherAiUsd > 0.005 &&
              ` AI of deleted organizations and of visitors not signed in: ${money(data.otherAiUsd / data.usdPerGbp)}, taken off the total.`}
          </p>
        </>
      )}
    </div>
  );
};
