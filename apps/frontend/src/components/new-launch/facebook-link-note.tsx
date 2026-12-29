'use client';

import { FC } from 'react';
import useSWR from 'swr';
import i18next from 'i18next';
import { useShallow } from 'zustand/react/shallow';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import {
  countFacebookLinks,
  FACEBOOK_FREE_LINK_POSTS,
} from '@gitroom/helpers/utils/facebook.links';
import { useExistingData } from '@gitroom/frontend/components/launches/helpers/use.existing.data';
import {
  SelectedIntegrations,
  useLaunchStore,
} from '@gitroom/frontend/components/new-launch/store';
import { ordinal } from '@gitroom/frontend/components/new-launch/ordinal';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

const PageNote: FC<{ page: SelectedIntegrations; named: boolean }> = ({
  page,
  named,
}) => {
  const t = useT();
  const fetch = useFetch();
  const existing = useExistingData();
  const { id, name } = page.integration;
  const { values, date } = useLaunchStore(
    useShallow((state) => ({
      values:
        state.internal.find((p) => p.integration.id === id)?.integrationValue ||
        state.global,
      date: state.channelDates[id] || state.date,
    }))
  );
  // The post being written, counted the way the server counts the others.
  const here = countFacebookLinks(
    values.map((value, index) => ({
      id: String(index),
      parentPostId: index ? '0' : null,
      content: value.content,
      settings: index
        ? null
        : JSON.stringify(
            page.ref?.current?.getValues?.()?.settings || page.settings || {}
          ),
    }))
  );
  const group =
    existing.integration === id
      ? existing.group
      : existing.siblings?.find((p) => p.integration === id)?.group;
  const query = new URLSearchParams({
    integration: id,
    date: date.toISOString(),
    ...(group ? { group } : {}),
  });
  const { data } = useSWR(
    here ? `/posts/facebook-links?${query}` : null,
    async (path: string): Promise<{ count: number } | null> => {
      const response = await fetch(path);
      return response.ok ? response.json() : null;
    },
    {
      revalidateOnFocus: false,
      keepPreviousData: true,
      shouldRetryOnError: false,
    }
  );
  const nth = (data?.count || 0) + here;
  if (!here || !data || nth <= FACEBOOK_FREE_LINK_POSTS) {
    return null;
  }

  return (
    <div
      role="note"
      className="mb-[12px] flex flex-col gap-[4px] rounded-[12px] border border-[#a78bfa]/40 bg-[#a78bfa]/10 px-[16px] py-[12px]"
    >
      <div className="text-[14px] font-semibold">
        {named && `${name}: `}
        {t(
          'facebook_links_title',
          'This is your {{nth}} Facebook post with a link this month.',
          { nth: ordinal(nth, i18next.resolvedLanguage || 'en') }
        )}
      </div>
      <div className="text-[13px] text-customColor18">
        {t(
          'facebook_links_explanation',
          'Facebook may limit Pages to {{limit}} a month, so people might not be able to click this link. This limit is set by Facebook, not by Postra. Posts without a link have no limit. If you need more links, Facebook sells a higher limit with its Meta One plans.',
          { limit: FACEBOOK_FREE_LINK_POSTS }
        )}{' '}
        <a
          href="/help#channel-facebook"
          target="_blank"
          rel="noreferrer"
          className="underline text-textColor"
        >
          {t('facebook_links_help', 'How the limit works')}
        </a>
      </div>
    </div>
  );
};

/** From the 9th post with a link in a month: Facebook may not make it a link. */
export const FacebookLinkNote: FC = () => {
  const { current, selected } = useLaunchStore(
    useShallow((state) => ({
      current: state.current,
      selected: state.selectedIntegrations,
    }))
  );
  const pages = selected.filter(
    (p) =>
      p.integration.identifier === 'facebook' &&
      (current === 'global' || current === p.integration.id)
  );
  return (
    <>
      {pages.map((page) => (
        <PageNote
          key={page.integration.id}
          page={page}
          named={pages.length > 1}
        />
      ))}
    </>
  );
};
