'use client';

import { FC, useCallback, useMemo, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  CalendarContext,
  useCalendar,
} from '@gitroom/frontend/components/launches/calendar.context';
import {
  CalendarItem,
  usePostActions,
} from '@gitroom/frontend/components/launches/calendar';
import { SelectCustomer } from '@gitroom/frontend/components/launches/select.customer';
import { SelectChannels } from '@gitroom/frontend/components/launches/select.channels';
import { DNDProvider } from '@gitroom/frontend/components/launches/helpers/dnd.provider';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import {
  fromUtc,
  newDayjs,
} from '@gitroom/frontend/components/layout/set.timezone';
import { isUSCitizen } from '@gitroom/frontend/components/launches/helpers/isuscitizen.utils';
import { useDebouncedSearch } from '@gitroom/frontend/components/admin/use-debounced-search';

// Find a post by its text, in any week (upstream 52ccf484e).

const SWR_PREFIX = '/posts/search?';

type SearchPage = { posts: any[]; hasMore: boolean; cursor: number };

const useSearchPosts = (params: string) => {
  const fetch = useFetch();
  const load = useCallback(
    async (url: string): Promise<SearchPage> => {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Search failed: ${response.status}`);
      }
      return response.json();
    },
    [fetch]
  );
  return useSWR<SearchPage>(`${SWR_PREFIX}${params}`, load, {
    revalidateOnFocus: false,
  });
};

const Note: FC<{ children: string }> = ({ children }) => (
  <div role="status" className="text-textColor/70 text-center py-[20px]">
    {children}
  </div>
);

const SearchPostsPage: FC<{
  params: string;
  cursor: number;
  isLast: boolean;
  onMutate: () => void;
  loadMore: (cursor: number) => void;
}> = ({ params, cursor, isLast, onMutate, loadMore }) => {
  const t = useT();
  const user = useUser();
  const { integrations } = useCalendar();
  const modal = useModals();
  const { data, error, isLoading } = useSearchPosts(
    `${params}&cursor=${cursor}`
  );
  // The editor closes on its own: the search it was opened from stays.
  const closeEditor = useCallback(
    () => modal.closeById('add-edit-modal'),
    [modal.closeById]
  );
  const {
    editPost,
    deletePost,
    copyDebugJson,
    openStatistics,
    openMissingRelease,
  } = usePostActions(onMutate, closeEditor);

  if (isLoading) {
    return <Note>{t('loading', 'Loading')}</Note>;
  }

  if (error || !data) {
    return (
      <Note>
        {t(
          'search_posts_failed',
          'The search did not go through. Please try again.'
        )}
      </Note>
    );
  }

  return (
    <>
      {!data.posts.length && (
        <Note>
          {cursor || data.hasMore
            ? t('no_more_posts_found', 'No more posts found here')
            : t('no_posts_found', 'No posts found')}
        </Note>
      )}
      {data.posts.map((post) => (
        <div key={post.id} className="flex flex-col gap-[4px]">
          <div className="text-textColor/70 text-[12px]">
            {fromUtc(post.publishDate).format(
              isUSCitizen() ? 'MMMM D, YYYY, hh:mm A' : 'D MMMM YYYY, HH:mm'
            )}
          </div>
          <CalendarItem
            display="day"
            isBeforeNow={false}
            date={fromUtc(post.publishDate)}
            state={post.state}
            statistics={openStatistics(post.id)}
            missingRelease={openMissingRelease(post.id)}
            editPost={editPost(post, false)}
            duplicatePost={editPost(post, true)}
            copyDebugJson={user?.isSuperAdmin ? copyDebugJson(post) : undefined}
            post={post}
            integrations={integrations}
            deletePost={deletePost(post)}
          />
        </div>
      ))}
      {isLast && data.hasMore && (
        <button
          type="button"
          onClick={() => loadMore(data.cursor)}
          className="self-center cursor-pointer px-[16px] py-[8px] rounded-[8px] border border-newTableBorder hover:text-textItemFocused hover:bg-boxFocused text-[14px]"
        >
          {t('load_more', 'Load more')}
        </button>
      )}
    </>
  );
};

const fieldClass =
  'bg-newBgColorInner border border-newTableBorder rounded-[8px] text-[14px] text-textColor outline-none focus:border-sky-400';

const SearchPostsContent: FC = () => {
  const t = useT();
  const calendar = useCalendar();
  const [input, setInput, keywords] = useDebouncedSearch();
  const [customer, setCustomer] = useState(calendar.customer);
  const [selectedChannels, setSelectedChannels] = useState(
    calendar.selectedChannels
  );
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const { mutate } = useSWRConfig();

  const params = useMemo(
    () =>
      new URLSearchParams({
        keywords,
        ...(customer ? { customer } : {}),
        ...(selectedChannels
          ? { integrations: selectedChannels.join(',') }
          : {}),
        ...(startDate
          ? { startDate: newDayjs(startDate).startOf('day').utc().format() }
          : {}),
        ...(endDate
          ? { endDate: newDayjs(endDate).endOf('day').utc().format() }
          : {}),
      }).toString(),
    [keywords, customer, selectedChannels, startDate, endDate]
  );

  // The pages shown belong to one search; another search starts at its first.
  const [paging, setPaging] = useState({ params, cursors: [0] });
  const cursors = paging.params === params ? paging.cursors : [0];
  const loadMore = useCallback(
    (next: number) => setPaging({ params, cursors: [...cursors, next] }),
    [params, cursors]
  );

  const changeCustomer = useCallback((value: string) => {
    setCustomer(value);
    setSelectedChannels(null);
  }, []);

  const onMutate = useCallback(() => {
    setPaging({ params, cursors: [0] });
    mutate((key) => typeof key === 'string' && key.startsWith(SWR_PREFIX));
  }, [mutate, params]);

  return (
    <CalendarContext.Provider
      value={{ ...calendar, customer, selectedChannels, setSelectedChannels }}
    >
      <div className="flex flex-col gap-[16px] text-textColor">
        <input
          type="search"
          value={input}
          maxLength={200}
          onChange={(e) => setInput(e.target.value)}
          aria-label={t('search_posts', 'Search posts')}
          placeholder={t(
            'search_posts_placeholder',
            'A word or phrase from the post'
          )}
          className={`${fieldClass} w-full h-[44px] px-[14px]`}
        />
        <div className="flex flex-row flex-wrap gap-[8px] items-end">
          <SelectCustomer
            allowAll
            customer={customer as string}
            onChange={changeCustomer}
            integrations={calendar.integrations}
          />
          <SelectChannels />
          <label className="flex flex-col gap-[6px] text-[12px] phone:flex-1 phone:min-w-0">
            {t('search_posts_from', 'From')}
            <input
              type="date"
              value={startDate}
              max={endDate || undefined}
              onChange={(e) => setStartDate(e.target.value)}
              className={`${fieldClass} w-full h-[42px] px-[10px]`}
            />
          </label>
          <label className="flex flex-col gap-[6px] text-[12px] phone:flex-1 phone:min-w-0">
            {t('search_posts_to', 'To')}
            <input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
              className={`${fieldClass} w-full h-[42px] px-[10px]`}
            />
          </label>
        </div>
        <div className="flex flex-col gap-[10px] max-h-[60vh] overflow-auto -mx-[10px] px-[10px] py-[8px] scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor">
          {keywords.length < 2 ? (
            <Note>
              {t(
                'search_posts_hint',
                'Type at least 2 characters to search your posts'
              )}
            </Note>
          ) : (
            cursors.map((cursor, index) => (
              <SearchPostsPage
                key={cursor}
                params={params}
                cursor={cursor}
                isLast={index === cursors.length - 1}
                onMutate={onMutate}
                loadMore={loadMore}
              />
            ))
          )}
        </div>
      </div>
    </CalendarContext.Provider>
  );
};

// Opened from the calendar's filter bar, rendered by the modal manager, which
// sits outside the calendar: its context comes along as a prop.
export const SearchPostsModal: FC<{
  calendar: ReturnType<typeof useCalendar>;
}> = ({ calendar }) => (
  <CalendarContext.Provider value={calendar}>
    <DNDProvider>
      <SearchPostsContent />
    </DNDProvider>
  </CalendarContext.Provider>
);
