'use client';

import 'reflect-metadata';
import {
  createContext,
  FC,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import dayjs from 'dayjs';
import useSWR, { mutate } from 'swr';
import { REVIEWS_KEY } from '@gitroom/frontend/components/launches/review.sign';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Post, Integration, Tags } from '@prisma/client';
import { useSearchParams } from 'next/navigation';
import isoWeek from 'dayjs/plugin/isoWeek';
import weekOfYear from 'dayjs/plugin/weekOfYear';
import { extend } from 'dayjs';
import useCookie from 'react-use-cookie';
import {
  fromUtc,
  newDayjs,
} from '@gitroom/frontend/components/layout/set.timezone';
import { timer } from '@gitroom/helpers/utils/timer';
import { expandPostsList, expandPosts } from '@gitroom/helpers/utils/posts.list.minify';
import { calendarRefreshInterval } from './calendar.helpers';
import { useIsMobile } from '@gitroom/frontend/components/ui/use.is.mobile';
extend(isoWeek);
extend(weekOfYear);

export type ListStateFilter = 'all' | 'scheduled' | 'draft' | 'published';

export const CalendarContext = createContext({
  startDate: newDayjs().startOf('isoWeek').format('YYYY-MM-DD'),
  endDate: newDayjs().endOf('isoWeek').format('YYYY-MM-DD'),
  customer: null as string | null,
  loading: true,
  sets: [] as { name: string; id: string; content: string[] }[],
  signature: undefined as any,
  composerDefaults: async () => ({
    sets: [] as { name: string; id: string; content: string[] }[],
    signature: undefined as any,
  }),
  comments: [] as Array<{
    date: string;
    total: number;
  }>,
  integrations: [] as (Integrations & {
    refreshNeeded?: boolean;
  })[],
  trendings: [] as string[],
  posts: [] as Array<
    Post & {
      integration: Integration;
      tags: {
        tag: Tags;
      }[];
    }
  >,
  // The publish date of each post, in the user's timezone. Keyed by the post
  // itself: the occurrences of a recurring post share the same id.
  postDates: new Map<object, dayjs.Dayjs>(),
  reloadCalendarView: () => {
    /** empty **/
  },
  display: 'week',
  setFilters: (filters: {
    startDate: string;
    endDate: string;
    display: 'week' | 'month' | 'day' | 'list';
    customer: string | null;
  }) => {
    /** empty **/
  },
  changeDate: (id: string, date: dayjs.Dayjs) => {
    /** empty **/
  },
  startMove: (id: string) => 0 as number,
  revertDate: (id: string, move: number) => {
    /** empty **/
  },
  // List view specific
  listPosts: [] as Array<
    Post & {
      integration: Integration;
      tags: {
        tag: Tags;
      }[];
    }
  >,
  listPage: 0,
  listTotalPages: 0,
  setListPage: (page: number) => {
    /** empty **/
  },
  listState: 'all' as ListStateFilter,
  setListState: (state: ListStateFilter) => {
    /** empty **/
  },
  // Channels shown in the calendar and list; null = all of them.
  selectedChannels: null as string[] | null,
  setSelectedChannels: (channels: string[] | null) => {
    /** empty **/
  },
  currentHour: newDayjs().startOf('hour'),
});

export interface Integrations {
  name: string;
  // The platform's own name when the channel is renamed in Postra.
  originalName?: string;
  id: string;
  disabled?: boolean;
  inBetweenSteps: boolean;
  editor: 'none' | 'normal' | 'markdown' | 'html';
  stripLinks?: boolean;
  display: string;
  identifier: string;
  type: string;
  picture: string;
  changeProfilePicture: boolean;
  additionalSettings: string;
  changeNickName: boolean;
  // Whether first comment works on THIS channel — the platform scope it needs
  // isn't granted to every account. Absent on older payloads: treat as allowed.
  canComment?: boolean;
  // First comment is a step of the owner's own, where this workspace is
  // offered it: TikTok's second authorization in the channel menu, a
  // reconnect on YouTube (canComment says whether it was taken).
  commentSetup?: 'tiktok' | 'youtube';
  // See PostingTime: local minutes with an IANA zone, or UTC minutes.
  time: {
    time: number;
    tz?: string;
  }[];
  customer?: {
    name?: string;
    id?: string;
  };
}

// Helper function to get start and end dates based on display type
// The current time rounded down to the unit. It checks every minute, so it
// also catches up within a minute after the computer wakes from sleep
// (upstream 47175b5a).
export const useNow = (unit: 'minute' | 'hour' = 'minute') => {
  const [now, setNow] = useState(() => newDayjs().startOf(unit).valueOf());
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const tick = () => {
      // the same number is no re-render, so the hour clock renders once an hour
      setNow(newDayjs().startOf(unit).valueOf());
      timeout = setTimeout(tick, 60000 - (Date.now() % 60000));
    };
    tick();
    return () => clearTimeout(timeout);
  }, [unit]);
  return useMemo(() => newDayjs(now), [now]);
};

function getDateRange(display: string, referenceDate?: string) {
  const date = referenceDate ? newDayjs(referenceDate) : newDayjs();

  switch (display) {
    case 'day':
      return {
        startDate: date.format('YYYY-MM-DD'),
        endDate: date.format('YYYY-MM-DD'),
      };
    case 'week':
      return {
        startDate: date.startOf('isoWeek').format('YYYY-MM-DD'),
        endDate: date.endOf('isoWeek').format('YYYY-MM-DD'),
      };
    case 'month':
      return {
        startDate: date.startOf('month').format('YYYY-MM-DD'),
        endDate: date.endOf('month').format('YYYY-MM-DD'),
      };
    default:
      return {
        startDate: date.startOf('isoWeek').format('YYYY-MM-DD'),
        endDate: date.endOf('isoWeek').format('YYYY-MM-DD'),
      };
  }
}

// The month view draws six weeks from the Monday before the 1st (calendar.tsx),
// so days of the months around it are on screen too. Fetching only the month
// left those cells empty, and a post added in one seemed not to save.
export const fetchRange = (
  display: string,
  startDate: string,
  endDate: string
) => {
  if (display !== 'month') {
    return { start: newDayjs(startDate), end: newDayjs(endDate) };
  }
  const first = newDayjs(startDate).startOf('month');
  const start = first.subtract(first.isoWeekday() - 1, 'day');
  return { start, end: start.add(41, 'day') };
};

export const CalendarWeekProvider: FC<{
  children: ReactNode;
  integrations: Integrations[];
}> = ({ children, integrations }) => {
  const fetch = useFetch();
  const [internalData, setInternalData] = useState([] as any[]);
  const [trendings] = useState<string[]>([]);
  const searchParams = useSearchParams();
  const [displaySaved, setDisplaySaved] = useCookie('calendar-display', 'week');
  const display = searchParams.get('display') || displaySaved;

  // List view state
  const [listPage, setListPage] = useState(0);
  const [listState, setListStateRaw] = useState<ListStateFilter>('all');
  const setListState = useCallback((next: ListStateFilter) => {
    setListStateRaw(next);
    setListPage(0);
  }, []);

  // Channel filter above the calendar (upstream 9bf96ebc, 2a2c85c4): the grid
  // filters what it already loaded, the list asks the server so its page
  // count stays right.
  const [selectedChannels, setSelectedChannelsRaw] = useState<
    string[] | null
  >(null);
  const setSelectedChannels = useCallback((next: string[] | null) => {
    setSelectedChannelsRaw(next);
    setListPage(0);
  }, []);

  // Initialize with current date range based on URL params or defaults
  const initStartDate = searchParams.get('startDate');
  const initEndDate = searchParams.get('endDate');
  const initCustomer = searchParams.get('customer');

  const initialRange =
    initStartDate && initEndDate
      ? { startDate: initStartDate, endDate: initEndDate }
      : getDateRange(display);

  // A phone opens on the list from the first render. It used to open on the
  // saved view and switch a moment later (the effect further down), and that
  // switch rewrote the address: a tap on Agent, Media or a menu entry made in
  // that moment was dropped and the calendar stayed.
  const [filters, setFilters] = useState(() => {
    const phone =
      typeof window !== 'undefined' &&
      window.matchMedia('(max-width: 767px)').matches;
    if (phone && display !== 'list') {
      const today = newDayjs().format('YYYY-MM-DD');
      return {
        startDate: today,
        endDate: today,
        customer: initCustomer || null,
        display: 'list',
      };
    }
    return {
      startDate: initialRange.startDate,
      endDate: initialRange.endDate,
      customer: initCustomer || null,
      display,
    };
  });

  // Another agency client has other channels.
  useEffect(() => {
    setSelectedChannels(null);
  }, [filters.customer]);

  const params = useMemo(() => {
    return new URLSearchParams({
      display: filters.display,
      startDate: filters.startDate,
      endDate: filters.endDate,
      customer: filters?.customer?.toString() || '',
    }).toString();
  }, [filters]);

  // Calendar view data fetcher
  const loadData = useCallback(async () => {
    const range = fetchRange(filters.display, filters.startDate, filters.endDate);
    const modifiedParams = new URLSearchParams({
      display: filters.display,
      customer: filters?.customer?.toString() || '',
      startDate: range.start.startOf('day').utc().format(),
      endDate: range.end.endOf('day').utc().format(),
    }).toString();

    const data = await (await fetch(`/posts?${modifiedParams}`)).json();
    return expandPosts(data);
  }, [filters, params]);

  // List view data fetcher
  const listParams = useMemo(() => {
    return new URLSearchParams({
      page: listPage.toString(),
      limit: '100',
      customer: filters?.customer?.toString() || '',
      state: listState,
      ...(selectedChannels ? { integrations: selectedChannels.join(',') } : {}),
    }).toString();
  }, [listPage, filters.customer, listState, selectedChannels]);

  const loadListData = useCallback(async () => {
    const response = await fetch(`/posts/list?${listParams}`);
    return expandPostsList(await response.json());
  }, [listParams]);

  // SWR for calendar view
  const {
    data: calendarData,
    isLoading: calendarIsLoading,
    mutate: mutateCalendar,
  } = useSWR(
    filters.display !== 'list' ? `/posts-${params}` : null,
    loadData,
    {
      // Hourly, but every 15 s while a queued post is due, and again when
      // the tab comes back into focus: a post published in the background
      // used to keep its "scheduled" tile until a reload.
      refreshInterval: (latest) =>
        calendarRefreshInterval(latest?.posts, Date.now()),
      refreshWhenOffline: false,
      refreshWhenHidden: false,
      revalidateOnFocus: true,
      focusThrottleInterval: 60000,
    }
  );

  // SWR for list view
  const {
    data: listData,
    isLoading: listIsLoading,
    mutate: mutateList,
  } = useSWR(
    filters.display === 'list' ? `/posts-list-${listParams}` : null,
    loadListData,
    {
      refreshInterval: 3600000,
      refreshWhenOffline: false,
      refreshWhenHidden: false,
      revalidateOnFocus: true,
      focusThrottleInterval: 60000,
    }
  );

  const defaultSign = useCallback(async () => {
    return await (await fetch('/signatures/default')).json();
  }, []);

  const setList = useCallback(async () => {
    return (await fetch('/sets')).json();
  }, []);

  const { data: sets, mutate: reloadSets } = useSWR('sets', setList, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    revalidateOnMount: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });
  const { data: sign, mutate: reloadSign } = useSWR('default-sign', defaultSign, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    revalidateOnMount: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });

  // "Create post" or a calendar cell clicked right after the page loads can
  // beat these two requests; wait for them instead of opening the composer
  // without the set picker or the auto-add signature.
  const composerDefaults = useCallback(async () => {
    const [loadedSets, loadedSign] = await Promise.all([
      sets !== undefined ? sets : reloadSets(),
      sign !== undefined ? sign : reloadSign(),
    ]);
    return { sets: loadedSets || [], signature: loadedSign };
  }, [sets, sign, reloadSets, reloadSign]);

  const setFiltersWrapper = useCallback(
    (newFilters: {
      startDate: string;
      endDate: string;
      display: 'week' | 'month' | 'day' | 'list';
      customer: string | null;
    }) => {
      // The list a phone is put on is not a choice of the user. Saved, it
      // made the calendar open as a list on a wide window too, after the
      // window had once been narrow.
      if (!window.matchMedia('(max-width: 767px)').matches) {
        setDisplaySaved(newFilters.display);
      }
      setFilters(newFilters);
      setInternalData([]);

      // Reset page when switching to list view
      if (newFilters.display === 'list') {
        setListPage(0);
      }

      const path = [
        `startDate=${newFilters.startDate}`,
        `endDate=${newFilters.endDate}`,
        `display=${newFilters.display}`,
        newFilters.customer ? `customer=${newFilters.customer}` : ``,
      ].filter((f) => f);
      // Other parameters stay: on a phone the switch to the list view right
      // after signup took `onboarding=true` with it and closed the welcome
      // window ("Connect Your Channels") as it opened.
      const rest = new URLSearchParams(window.location.search);
      for (const key of ['startDate', 'endDate', 'display', 'customer']) {
        rest.delete(key);
      }
      const extra = rest.toString();
      window.history.replaceState(
        null,
        '',
        `/launches?${path.join('&')}${extra ? `&${extra}` : ''}`
      );
    },
    []
  );

  // On a phone the week/month/day grids are unreadable, so force the agenda
  // (list) view, as the mobile app does. The list has its own endpoint
  // (/posts/list), so this switches the data too. Desktop (isMobile=false)
  // is untouched.
  // A window that grows wide again goes back to the view the user chose.
  const isMobile = useIsMobile();
  const listForced = useRef(false);
  useEffect(() => {
    if (isMobile) {
      if (displaySaved !== 'list') {
        listForced.current = true;
      }
      if (filters.display !== 'list') {
        const today = newDayjs().format('YYYY-MM-DD');
        setFiltersWrapper({
          startDate: today,
          endDate: today,
          display: 'list',
          customer: filters.customer,
        });
      }
      return;
    }
    if (!listForced.current) {
      return;
    }
    listForced.current = false;
    if (filters.display === 'list' && displaySaved !== 'list') {
      setFiltersWrapper({
        ...getDateRange(displaySaved),
        display: displaySaved as 'week' | 'month' | 'day',
        customer: filters.customer,
      });
    }
  }, [
    isMobile,
    displaySaved,
    filters.display,
    filters.customer,
    setFiltersWrapper,
  ]);

  const posts = useMemo(() => calendarData?.posts || [], [calendarData?.posts]);
  const comments = useMemo(() => calendarData?.comments || [], [calendarData?.comments]);

  // List view data
  const listPosts = useMemo(() => listData?.posts || [], [listData?.posts]);
  const listTotal = listData?.total || 0;
  const listTotalPages = Math.ceil(listTotal / 100);

  const changeDate = useCallback(
    (id: string, date: dayjs.Dayjs) => {
      setInternalData((d) =>
        d.map((post: Post) => {
          if (post.id === id) {
            return {
              ...post,
              publishDate: date.utc().format('YYYY-MM-DDTHH:mm:ss'),
            };
          }
          return post;
        })
      );
    },
    [posts, internalData]
  );

  useEffect(() => {
    if (posts) {
      setInternalData(posts);
    }
  }, [posts]);

  // Combined reload function that handles both calendar and list views
  const reloadCalendarView = useCallback(() => {
    mutateCalendar();
    mutateList();
    // An edited post needs a new answer from the client.
    mutate(REVIEWS_KEY);
  }, [mutateCalendar, mutateList]);

  // A move the server refused: the tile was moved on screen at once
  // (changeDate) and stays there, because a reload that brings the same
  // posts back leaves local state alone. Put back this post
  // only, at the date the server has, so another move made meanwhile stays.
  // Each move of a post is numbered; a refusal that arrives after a newer
  // move of the same post is not undone over it.
  const postsRef = useRef(posts);
  postsRef.current = posts;
  const moves = useRef(new Map<string, number>());
  const startMove = useCallback((id: string) => {
    const move = (moves.current.get(id) || 0) + 1;
    moves.current.set(id, move);
    return move;
  }, []);
  const revertDate = useCallback((id: string, move: number) => {
    if (moves.current.get(id) !== move) return;
    const saved = postsRef.current.find((p: Post) => p.id === id);
    if (!saved) return;
    setInternalData((d) =>
      d.map((post: Post) =>
        post.id === id ? { ...post, publishDate: saved.publishDate } : post
      )
    );
  }, []);

  // Determine loading state based on current view
  const loading = filters.display === 'list' ? listIsLoading : calendarIsLoading;

  // One clock for every calendar cell, instead of a timer per cell.
  const currentHour = useNow('hour');

  // Every calendar cell looks for its posts in the whole list, so the dates
  // are parsed once here instead of in each cell.
  const postDates = useMemo(
    () =>
      new Map<object, dayjs.Dayjs>(
        internalData.map((post: Post) => [post, fromUtc(post.publishDate)])
      ),
    [internalData]
  );

  return (
    <CalendarContext.Provider
      value={{
        trendings,
        reloadCalendarView,
        ...filters,
        posts: calendarIsLoading
          ? []
          : selectedChannels
          ? internalData.filter((p: any) =>
              selectedChannels.includes(p.integration?.id)
            )
          : internalData,
        postDates,
        loading,
        integrations,
        setFilters: setFiltersWrapper,
        changeDate,
        startMove,
        revertDate,
        comments,
        sets: sets || [],
        signature: sign,
        composerDefaults,
        // List view specific
        listPosts,
        listPage,
        listTotalPages,
        setListPage,
        listState,
        setListState,
        selectedChannels,
        setSelectedChannels,
        currentHour,
      }}
    >
      {children}
    </CalendarContext.Provider>
  );
};

export const useCalendar = () => useContext(CalendarContext);
