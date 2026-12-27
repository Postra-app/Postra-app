'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Input } from '@gitroom/react/form/input';
import { useDebouncedSearch } from '@gitroom/frontend/components/admin/use-debounced-search';
import { tierBadgeClass, tierName, withReason } from './admin-ui';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useToaster } from '@gitroom/react/toaster/toaster';

interface OrgSubscription {
  subscriptionTier: string;
  period: string;
  totalChannels: number;
  isLifetime: boolean;
  cancelAt: string | null;
}

interface OrgItem {
  id: string;
  name: string;
  createdAt: string;
  signupSource?: string | null;
  signupMedium?: string | null;
  signupCampaign?: string | null;
  subscription: OrgSubscription | null;
  _count: {
    users: number;
    Integration: number;
    post: number;
  };
  aiThisMonth?: { calls: number; credits: number; usd: number };
}

interface OrgResponse {
  items: OrgItem[];
  total: number;
  page: number;
  limit: number;
}

export const AdminOrganizationsComponent = () => {
  const fetch = useFetch();
  const t = useT();
  const toaster = useToaster();
  const [searchInput, setSearchInput, search] = useDebouncedSearch();
  // 0-indexed: the backend computes skip = page * limit
  const [page, setPage] = useState(0);
  const limit = 20;

  const load = useCallback(
    async (key: string) => {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
        ...(search ? { search } : {}),
      });
      const res = await fetch(`/admin/organizations?${params.toString()}`);
      if (!res.ok) throw new Error('Failed to load organizations');
      return res.json() as Promise<OrgResponse>;
    },
    [page, search]
  );

  const { data, isLoading, error, mutate } = useSWR<OrgResponse>(
    `/admin/organizations-${page}-${search}`,
    load,
    {
      // revalidateIfStale stays on: with it off, coming back to this tab
      // inside the same SPA session re-used the cached page and made no
      // request at all, so a tier changed from Users showed the old value
      // until a full reload. Measured: two returns, zero fetches.
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      refreshInterval: 0,
    }
  );

  const totalPages = data ? Math.ceil(data.total / limit) : 0;

  const handleSearch = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearchInput(e.target.value);
      setPage(0);
    },
    [setSearchInput]
  );

  /**
   * Delete one organization, leaving its members' logins alone.
   *
   * Account deletion already removed the organizations a user solely owns;
   * this is the other half — a workspace a customer wants gone, or one created
   * by mistake — which previously meant the database. The
   * objects behind its media rows go too, so no customer file outlives its
   * workspace in storage.
   */
  const deleteOrganization = useCallback(
    (org: OrgItem) => async () => {
      if (
        !(await deleteDialog(
          t(
            'admin_delete_organization_confirm',
            `Permanently delete ${org.name}, its ${org._count.Integration} channel(s), ${org._count.post} post(s) and every file it holds? Members keep their accounts. This cannot be undone.`
          ),
          t('admin_delete_organization', 'Delete')
        ))
      ) {
        return;
      }

      const res = await fetch('/admin/delete-organization', {
        method: 'POST',
        body: JSON.stringify({ organizationId: org.id }),
      });
      if (!res.ok) {
        toaster.show(
          await withReason(
            res,
            t('admin_delete_organization_failed', 'Delete failed')
          ),
          'warning'
        );
        return;
      }
      toaster.show(
        t('admin_delete_organization_done', 'Organization deleted'),
        'success'
      );
      await mutate();
    },
    [fetch, toaster, t, mutate]
  );

  return (
    <div className="flex flex-col gap-[20px]">
      <h2 className="text-[20px] font-semibold">
        {t('admin_organizations', 'Organizations')}
      </h2>

      <div className="max-w-[500px]">
        <Input
          autoComplete="off"
          placeholder={t(
            'admin_search_organization_placeholder',
            'Search by name...'
          )}
          name="org-search"
          disableForm={true}
          // label="" makes the shared Input skip its label block entirely, so
          // the field reached a screen reader with nothing but a placeholder.
          label=""
          aria-label={t('admin_search_organizations', 'Search organizations')}
          removeError={true}
          value={searchInput}
          onChange={handleSearch}
        />
      </div>

      <div className="rounded-[8px] border border-white/10 overflow-hidden overflow-x-auto">
        {/* overflow-x-auto, not overflow-hidden: the app shell clips its own
            overflow, so anything past the edge was unreachable rather than
            scrollable. */}
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="text-left border-b border-white/10 bg-white/3">
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {t('admin_name', 'Name')}
              </th>
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {t('admin_tier', 'Tier')}
              </th>
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {t('admin_period', 'Period')}
              </th>
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {t('admin_channels', 'Channels')}
              </th>
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {t('admin_users', 'Users')}
              </th>
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {/* Every post the org has ever created, drafts and failures
                    included. Stats and Growth both count published posts under
                    the same word, and the two numbers never agree. */}
                {t('admin_posts_all', 'Posts (all)')}
              </th>
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {t('admin_ai_this_month', 'AI this month')}
              </th>
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {t('admin_created', 'Created')}
              </th>
              <th className="p-[12px] text-[13px] font-medium text-newTextColor/60">
                {t('admin_signup_source', 'Source')}
              </th>
              <th className="p-[12px]" />
            </tr>
          </thead>
          <tbody>
            {isLoading && !data && (
              <tr>
                <td
                  colSpan={10}
                  className="p-[20px] text-center text-[13px] text-newTextColor/70"
                >
                  {t('admin_loading', 'Loading...')}
                </td>
              </tr>
            )}
            {error && (
              <tr>
                <td
                  colSpan={10}
                  className="p-[20px] text-center text-[13px] text-red-400"
                >
                  {t(
                    'admin_organizations_load_failed',
                    'Failed to load organizations.'
                  )}
                </td>
              </tr>
            )}
            {!error && data?.items.length === 0 && (
              <tr>
                <td
                  colSpan={10}
                  className="p-[20px] text-center text-[13px] text-newTextColor/70"
                >
                  {t('admin_no_organizations_found', 'No organizations found')}
                </td>
              </tr>
            )}
            {data?.items.map((org) => (
              <tr
                key={org.id}
                className="border-b border-white/5 hover:bg-white/3 transition-colors"
              >
                <td className="p-[12px] text-[13px] text-newTextColor">
                  {org.name}
                </td>
                <td className="p-[12px] text-[13px]">
                  <span
                    className={tierBadgeClass(
                      org.subscription?.subscriptionTier
                    )}
                  >
                    {tierName(org.subscription?.subscriptionTier)}
                  </span>
                </td>
                <td className="p-[12px] text-[13px] text-newTextColor/60">
                  {org.subscription?.isLifetime
                    ? 'Lifetime'
                    : org.subscription?.period ?? '-'}
                </td>
                {/* The count is the way in: "my channel keeps disconnecting"
                    starts with the organization, and the drill-down is this
                    link rather than a second panel of its own. */}
                <td className="p-[12px] text-[13px] text-newTextColor/60">
                  {org._count.Integration ? (
                    <Link
                      href={`/admin/channels?organizationId=${org.id}`}
                      className="text-[#7dd3fc] hover:underline"
                      title={t(
                        'admin_organization_channels_link',
                        'Token state for this organization'
                      )}
                    >
                      {org._count.Integration}
                    </Link>
                  ) : (
                    org._count.Integration
                  )}
                </td>
                <td className="p-[12px] text-[13px] text-newTextColor/60">
                  {org._count.users}
                </td>
                <td className="p-[12px] text-[13px] text-newTextColor/60">
                  {org._count.post}
                </td>
                {/* Calls to a model, credits (images and videos) and what
                    the month cost us so far. */}
                <td className="p-[12px] text-[13px] text-newTextColor/60 whitespace-nowrap">
                  {t(
                    'admin_ai_this_month_value',
                    '{{calls}} calls · {{credits}} credits · ${{usd}}',
                    {
                      calls: org.aiThisMonth?.calls ?? 0,
                      credits: org.aiThisMonth?.credits ?? 0,
                      usd: (org.aiThisMonth?.usd ?? 0).toFixed(2),
                    }
                  )}
                </td>
                <td className="p-[12px] text-[13px] text-newTextColor/60">
                  {new Date(org.createdAt).toLocaleDateString()}
                </td>
                {/* The campaign the sign-up came from: source / medium /
                    campaign, whichever were in the link. */}
                <td className="p-[12px] text-[13px] text-newTextColor/60">
                  {[org.signupSource, org.signupMedium, org.signupCampaign]
                    .filter(Boolean)
                    .join(' / ') || '-'}
                </td>
                <td className="p-[12px] text-[13px]">
                  <button
                    type="button"
                    onClick={deleteOrganization(org)}
                    className="px-[12px] h-[30px] rounded-[8px] text-[12px] border border-[rgba(248,113,113,0.4)] text-[#f87171] hover:bg-[rgba(248,113,113,0.1)] cursor-pointer transition-colors whitespace-nowrap"
                  >
                    {t('admin_delete_organization', 'Delete')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* The whole block, count included, used to be hidden when everything
          fitted on one page — so the number of organizations was invisible in
          the one state where it is easiest to read. */}
      {!!data && (
        <div className="flex items-center justify-between text-[13px]">
          <span className="text-newTextColor/60">
            {totalPages > 1
              ? `${t('admin_page', 'Page')} ${page + 1} / ${totalPages} (${
                  data.total
                } ${t('admin_total', 'total')})`
              : `${data.total} ${t('admin_total', 'total')}`}
          </span>
          <div className={totalPages > 1 ? 'flex gap-[8px]' : 'hidden'}>
            <button
              type="button"
              disabled={page <= 0}
              onClick={() => setPage((p) => p - 1)}
              className="px-[14px] h-[34px] rounded-[10px] text-[13px] border border-white/10 bg-white/3 hover:bg-white/[0.06] hover:border-white/25 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              {t('admin_prev', 'Prev')}
            </button>
            <button
              type="button"
              disabled={page >= totalPages - 1}
              onClick={() => setPage((p) => p + 1)}
              className="px-[14px] h-[34px] rounded-[10px] text-[13px] border border-white/10 bg-white/3 hover:bg-white/[0.06] hover:border-white/25 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              {t('admin_next', 'Next')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
