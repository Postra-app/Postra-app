'use client';

import React, {
  FC,
  Fragment,
  memo,
  useCallback,
  useMemo,
  useState,
} from 'react';
import { registerDayjsLocales } from '@gitroom/frontend/components/layout/dayjs.locales';
import {
  CalendarContext,
  Integrations,
  useCalendar,
  useNow,
} from '@gitroom/frontend/components/launches/calendar.context';
import dayjs from 'dayjs';
import { cellPostDate, dropTarget } from './calendar.helpers';
import localizedFormat from 'dayjs/plugin/localizedFormat';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { safeJsonParse } from '@gitroom/helpers/utils/safe.json.parse';
import { ExistingDataContextProvider } from '@gitroom/frontend/components/launches/helpers/use.existing.data';
import { deletePostQuestion } from '@gitroom/frontend/components/launches/helpers/delete.texts';
import { useDrag, useDrop } from 'react-dnd';
import { Integration, Post, State, Tags } from '@prisma/client';
import { useAddProvider } from '@gitroom/frontend/components/launches/add.provider.component';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { isFetchHandledError } from '@gitroom/helpers/utils/fetch.errors';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import isSameOrBefore from 'dayjs/plugin/isSameOrBefore';
import { groupBy, sortBy, uniqBy } from 'lodash';
import SafeImage from '@gitroom/react/helpers/safe.image';
import { extend } from 'dayjs';
import { isUSCitizen } from './helpers/isuscitizen.utils';
import {
  minutesInZone,
  postingMinutesInZone,
  slotDate,
} from './day-view.slots';
import { StatisticsModal } from '@gitroom/frontend/components/launches/statistics';
import { MissingReleaseModal } from '@gitroom/frontend/components/launches/missing-release.modal';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import i18next from 'i18next';
import dynamic from 'next/dynamic';
// Composer pulls ~13 @tiptap packages + Uppy + CopilotPopup — load it only
// when the modal actually opens instead of shipping it with the page bundle.
const AddEditModal = dynamic(
  () =>
    import('@gitroom/frontend/components/new-launch/add.edit.modal').then(
      (mod) => mod.AddEditModal
    ),
  { ssr: false }
);
import { CreationMethodBadge } from '@gitroom/frontend/components/launches/creation.method.badge';
import { ReviewSign } from '@gitroom/frontend/components/launches/review.sign';
import {
  PostTileAction,
  PostTileMenu,
} from '@gitroom/frontend/components/launches/post.tile.menu';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import copy from 'copy-to-clipboard';
import { readResponseError } from '@gitroom/helpers/utils/response.error';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import {
  fromUtc,
  getTimezone,
  newDayjs,
} from '@gitroom/frontend/components/layout/set.timezone';
import { Button } from '@gitroom/frontend/components/ui/button';

// Extend dayjs with necessary plugins
extend(isSameOrAfter);
extend(isSameOrBefore);
extend(localizedFormat);

// Every UI locale's dates, here and on every other page (layout).
registerDayjsLocales();

const convertTimeFormatBasedOnLocality = (time: number) => {
  if (isUSCitizen()) {
    return `${time === 12 ? 12 : time % 12}:00 ${time >= 12 ? 'PM' : 'AM'}`;
  } else {
    return `${time}:00`;
  }
};

export const hours = Array.from(
  {
    length: 24,
  },
  (_, i) => i
);

// The current time badge at the start of the now line (upstream 47175b5a).
const NowTime: FC<{ time: string }> = ({ time }) => (
  <div className="rounded-[6px] bg-[#38bdf8] px-[6px] text-[12px] leading-[20px] font-semibold text-[#06222e] whitespace-nowrap">
    {time}
  </div>
);

// The current time across the week. It ticks on its own, so the grid does not
// re-render every minute. An absolute grid child sits inside the grid area it
// names: the current hour's row (after the header row).
const WeekNowLine: FC<{ days: dayjs.Dayjs[] }> = ({ days }) => {
  const now = useNow();
  const todayIndex = days.findIndex((day) => day.isSame(now, 'day'));
  if (todayIndex === -1) {
    return null;
  }

  const gridRow = `${now.hour() + 2} / ${now.hour() + 3}`;
  const top = `${(now.minute() / 60) * 100}%`;
  return (
    <>
      {/* covers this hour's label; the current time takes its place */}
      <div
        className="absolute inset-0 rounded-[10px] bg-[rgb(13,19,34)] pointer-events-none"
        style={{ gridColumn: '1 / 2', gridRow }}
        aria-hidden="true"
      >
        <div className="absolute inset-e-[8px] -translate-y-1/2" style={{ top }}>
          <NowTime time={now.format(isUSCitizen() ? 'h:mm A' : 'H:mm')} />
        </div>
      </div>
      {/* a piece per day, so nothing shows through the gaps of the sticky header */}
      {days.map((day, index) => (
        <div
          key={day.format('YYYY-MM-DD')}
          className="absolute inset-s-0 inset-e-0 h-0 flex items-center z-15 pointer-events-none"
          style={{ gridColumn: `${index + 2} / ${index + 3}`, gridRow, top }}
          aria-hidden="true"
        >
          {index === todayIndex ? (
            <>
              <div className="w-[3px] h-[12px] rounded-full bg-[#38bdf8]" />
              <div className="flex-1 h-[3px] bg-[#38bdf8]" />
            </>
          ) : (
            <div className="flex-1 h-px bg-[#38bdf8] opacity-40" />
          )}
        </div>
      ))}
    </>
  );
};

// The current time between the slots of the day view, as tall as a slot's
// bottom margin.
const DayNowLine: FC<{ now: dayjs.Dayjs; className?: string }> = ({
  now,
  className,
}) => (
  <div
    className={clsx(
      'flex items-center h-[20px] shrink-0 pointer-events-none',
      className
    )}
    aria-hidden="true"
  >
    <NowTime time={now.format(isUSCitizen() ? 'hh:mm A' : 'HH:mm')} />
    <div className="flex-1 h-[3px] bg-[#38bdf8]" />
  </div>
);

// Shared hook for post actions (edit, delete, statistics). `closeEditor`:
// what the editor does when it is done, when not everything should close.
export const usePostActions = (
  onMutate?: () => void,
  closeEditor?: () => void
) => {
  const t = useT();
  const fetch = useFetch();
  const modal = useModals();
  const toaster = useToaster();
  const { integrations, reloadCalendarView } = useCalendar();

  const mutate = useCallback(() => {
    reloadCalendarView();
    onMutate?.();
  }, [reloadCalendarView, onMutate]);

  const editPost = useCallback(
    (loadPost: any, isDuplicate?: boolean) => async () => {
      const post = {
        ...loadPost,
        publishDate: loadPost.actualDate || loadPost.publishDate,
      };

      const data = await (await fetch(`/posts/group/${post.group}`)).json();
      // The post was deleted elsewhere (another tab, a teammate) since the
      // calendar loaded: 404, and data.posts[0] threw (upstream c1d55367).
      if (!data?.posts?.length) {
        toaster.show(t('post_not_found', 'Post not found'), 'warning');
        mutate();
        return;
      }
      const date = !isDuplicate
        ? null
        : (await (await fetch('/posts/find-slot')).json()).date;
      const publishDate = fromUtc(date || data.posts[0].publishDate);
      const ExistingData = !isDuplicate
        ? ExistingDataContextProvider
        : Fragment;
      modal.openModal({
        id: 'add-edit-modal',
        ariaLabel: t('post_editor', 'Post editor'),
        closeOnClickOutside: false,
        removeLayout: true,
        closeOnEscape: false,
        withCloseButton: false,
        askClose: true,
        fullScreen: true,
        classNames: {
          modal: 'w-full max-w-[1400px] text-textColor',
        },
        children: (
          <ExistingData value={data}>
            <AddEditModal
              {...(isDuplicate
                ? {
                    onlyValues: data.posts.map(
                      ({ image, settings, content }: any) => ({
                        image,
                        settings,
                        content,
                      })
                    ),
                  }
                : {})}
              allIntegrations={integrations.map((p) => ({ ...p }))}
              reopenModal={editPost(post)}
              mutate={mutate}
              onClose={closeEditor}
              integrations={
                isDuplicate
                  ? integrations
                  : integrations
                      .slice(0)
                      .filter((f) => f.id === data.integration)
                      .map((p) => ({
                        ...p,
                        picture: data.integrationPicture,
                      }))
              }
              date={publishDate}
            />
          </ExistingData>
        ),
        size: '80%',
        title: ``,
      });
    },
    [integrations, fetch, modal, mutate, closeEditor]
  );

  const copyDebugJson = useCallback(
    (post: any) => async () => {
      try {
        const data = await (
          await fetch(`/posts/group/${post.group}/debug-export`)
        ).json();
        copy(JSON.stringify(data, null, 2));
        toaster.show(
          t('debug_json_copied', 'Debug JSON copied to clipboard'),
          'success'
        );
      } catch {
        toaster.show(
          t('debug_json_copy_failed', 'Failed to copy debug data'),
          'warning'
        );
      }
    },
    [fetch, toaster, t]
  );

  const deletePost = useCallback(
    (post: any) => async () => {
      if (
        !(await deleteDialog(
          deletePostQuestion(t, {
            state: post.state,
            identifier: post.integration?.providerIdentifier,
          })
        ))
      ) {
        return;
      }

      try {
        const response = await fetch(`/posts/${post.group}`, {
          method: 'DELETE',
        });
        // This used to toast success without looking at the answer, so a 403,
        // a 500 or a dropped connection all said "deleted" and left the post
        // in the calendar.
        if (!response.ok) {
          toaster.show(
            `${t(
              'post_delete_failed',
              'Could not delete the post'
            )}: ${await readResponseError(response)}`,
            'warning'
          );
          return;
        }
        const { deleted } = await response.json();
        toaster.show(
          deleted
            ? t('post_deleted_successfully', 'Post deleted successfully')
            : t('post_already_deleted', 'This post had already been deleted'),
          deleted ? 'success' : 'warning'
        );
      } catch (e) {
        console.error('[Postra:posts] delete failed', e);
        toaster.show(
          t('post_delete_failed', 'Could not delete the post'),
          'warning'
        );
      }

      mutate();
    },
    [toaster, t, fetch, mutate]
  );

  const openStatistics = useCallback(
    (id: string) => () => {
      modal.openModal({
        title: t('statistics', 'Statistics'),
        closeOnClickOutside: true,
        closeOnEscape: true,
        withCloseButton: true,
        classNames: {
          modal: 'w-full max-w-[1400px]',
        },
        children: <StatisticsModal postId={id} />,
        size: '80%',
      });
    },
    [modal, t]
  );

  const openMissingRelease = useCallback(
    (id: string) => () => {
      modal.openModal({
        title: t('connect_post', 'Connect Post'),
        closeOnClickOutside: true,
        closeOnEscape: true,
        withCloseButton: true,
        classNames: {
          modal: 'w-full max-w-[800px]',
        },
        children: <MissingReleaseModal postId={id} onSuccess={mutate} />,
        size: '60%',
      });
    },
    [modal, t, mutate]
  );

  return { editPost, deletePost, copyDebugJson, openStatistics, openMissingRelease };
};

// One day view slot. Memoized, so the now line's minute tick does not
// re-render the slots.
const DaySlotColumn: FC<{ option: any[]; startDate: string; tz: string }> =
  memo(({ option, startDate, tz }) => {
    const calendar = useCalendar();
    return (
      <CalendarContext.Provider
        value={{
          ...calendar,
          // One icon per channel: two posts on one channel at the same
          // minute listed it twice (duplicate React keys, and the duplicate
          // list went into the new-post window). Upstream 4eafd2102.
          integrations: uniqBy(
            option.flatMap((p) => p.integration),
            (p: any) => p.id
          ),
        }}
      >
        <CalendarColumn getDate={slotDate(startDate, option[0].time, tz)} />
      </CalendarContext.Provider>
    );
  });

export const DayView = () => {
  const calendar = useCalendar();
  const { integrations, posts, startDate } = calendar;

  // Set dayjs locale based on current language
  const currentLanguage = i18next.resolvedLanguage || 'en';
  dayjs.locale(currentLanguage);

  const tz = getTimezone();

  const options = useMemo(() => {
    const createdPosts = posts.map((post) => {
      // post.integration is undefined when a post still references a channel
      // that was since disconnected/removed. The fields below already
      // optional-chain it; this find must too, or `post.integration.id` throws
      // "reading 'id'" inside the map and white-screens /launches.
      const integration = integrations.find(
        (i) => i.id === post?.integration?.id
      );
      return {
        integration: integration ? [integration] : [],
        image: post?.integration?.picture || '',
        identifier: post?.integration?.providerIdentifier || '',
        id: post?.integration?.id || '',
        name: post?.integration?.name || '',
        time: minutesInZone(post.publishDate, tz),
      };
    });
    return sortBy(
      Object.values(
        groupBy(
          [
            ...createdPosts,
            ...integrations.flatMap((p) =>
              p.time.flatMap((t) => ({
                integration: p,
                identifier: p?.identifier,
                name: p?.name,
                id: p?.id,
                image: p?.picture,
                time: postingMinutesInZone(t, startDate, tz),
              }))
            ),
          ],
          (p: any) => p.time
        )
      ),
      (p) => p[0].time
    );
  }, [integrations, posts, startDate, tz]);

  // The now line goes right before the first upcoming slot.
  const now = useNow();
  const nowIndex = useMemo(() => {
    const upcoming = options.findIndex((option) =>
      slotDate(startDate, option[0].time, tz).isAfter(now)
    );
    if (upcoming > 0) {
      return upcoming;
    }
    // before the first or after the last slot: only on today
    if (!options.length || !slotDate(startDate, 0, tz).isSame(now.tz(tz), 'day')) {
      return -1;
    }
    return upcoming === -1 ? options.length : upcoming;
  }, [options, startDate, tz, now]);

  return (
    <div className="flex flex-col gap-[10px] flex-1 relative">
      <div className="absolute inset-s-0 top-0 w-full h-full flex flex-col overflow-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor">
        {options.map((option, index) => (
          <Fragment key={option[0].time}>
            {/* sits in the 20px gap under the previous slot */}
            {index === nowIndex && (
              <DayNowLine
                now={now.tz(tz)}
                className={clsx(index > 0 && 'mt-[-20px]')}
              />
            )}
            <div className="text-center text-[14px] min-h-[21px] shrink-0">
              {slotDate(startDate, option[0].time, tz)
                // Not 'LT': in the English locale that is 12-hour too, so
                // "24 hours" changed nothing in the day view.
                .format(isUSCitizen() ? 'hh:mm A' : 'HH:mm')}
            </div>
            <div
              key={option[0].time}
              // shrink-0: this list is a height-capped flex column, so a slot with
              // several posts was squeezed back to 60px and its tiles spilled over
              // the neighbouring slots, hiding a failed post.
              className="min-h-[60px] shrink-0 rounded-[10px] flex justify-center items-center gap-[10px] mb-[20px]"
            >
              <DaySlotColumn option={option} startDate={startDate} tz={tz} />
            </div>
          </Fragment>
        ))}
        {nowIndex === options.length && (
          <DayNowLine now={now.tz(tz)} className="mt-[-20px]" />
        )}
      </div>
    </div>
  );
};
export const WeekView = () => {
  const { startDate, endDate } = useCalendar();
  const t = useT();

  // Use dayjs to get localized day names
  const localizedDays = useMemo(() => {
    const currentLanguage = i18next.resolvedLanguage || 'en';
    dayjs.locale(currentLanguage);

    const days = [];
    const weekStart = newDayjs(startDate);
    for (let i = 0; i < 7; i++) {
      const day = weekStart.add(i, 'day');
      days.push({
        name: day.format('dddd'),
        shortName: day.format('ddd'),
        day: day.format('L'),
        shortDay: day.format(isUSCitizen() ? 'M/D' : 'D/M'),
        date: day,
      });
    }
    return days;
  }, [i18next.resolvedLanguage, startDate]);

  return (
    <div className="flex flex-col text-textColor flex-1 phone:hidden">
      <div className="flex-1 relative">
        <div tabIndex={0} aria-label={t('week', 'Week')} className="launches-calendar-grid grid grid-cols-[80px_repeat(7,minmax(0,1fr))] gap-[6px] rounded-[18px] absolute h-full inset-s-0 top-0 w-full overflow-auto border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.9),rgba(10,14,26,0.94))] p-[6px] shadow-[0_28px_80px_rgba(2,6,23,0.28)] backdrop-blur-xl scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor">
          <div className="launches-calendar-header z-10 flex justify-center items-center flex-col h-[62px] rounded-[14px] border border-white/8 bg-[rgba(15,23,42,0.78)] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] sticky top-0"></div>
          {localizedDays.map((day, index) => (
            <div
              key={day.name}
              className="launches-calendar-header p-2 text-center flex justify-center items-center flex-col h-[62px] rounded-[14px] border border-white/8 bg-[rgba(15,23,42,0.82)] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] sticky top-0 z-20 backdrop-blur-xl"
            >
              {/* A day column is about 60px wide on a tablet: the full weekday
                  and date ran into the next column. Below 1300px the header
                  says "Wed" and "9/12". */}
              <div className="text-[13px] font-medium uppercase tracking-[0.08em] text-textColor/55">
                <span className="tablet:hidden">{day.name}</span>
                <span className="hidden tablet:inline">
                  {day.shortName}
                </span>
              </div>
              <div
                className={clsx(
                  // Under 1024px a column is about 50px: "10/12" with
                  // today's dot was wider than that in Firefox.
                  'text-[14px] max-lg:text-[12px] font-bold flex items-center justify-center gap-[6px] max-lg:gap-[2px] text-textColor/85',
                  day.day === newDayjs().format('L') && 'text-[#a78bfa]'
                )}
              >
                {day.day === newDayjs().format('L') && (
                  <div className="w-[6px] h-[6px] max-lg:w-[4px] max-lg:h-[4px] shrink-0 bg-[#38bdf8] rounded-full shadow-[0_0_12px_rgba(56,189,248,0.8)]" />
                )}
                <span className="tablet:hidden">{day.day}</span>
                <span className="hidden tablet:inline">
                  {day.shortDay}
                </span>
              </div>
            </div>
          ))}
          {hours.map((hour) => (
            <Fragment key={hour}>
              <div className="p-2 pe-4 text-center items-center justify-center flex text-[13px] font-semibold uppercase tracking-[0.08em] text-textColor/50">
                {convertTimeFormatBasedOnLocality(hour)}
              </div>
              {localizedDays.map((day, indexDay) => (
                <Fragment
                  key={`${startDate}-${day.date.format('YYYY-MM-DD')}-${hour}`}
                >
                  <div className="relative">
                    <CalendarColumn
                      getDate={day.date.hour(hour).startOf('hour')}
                    />
                  </div>
                </Fragment>
              ))}
            </Fragment>
          ))}
          <WeekNowLine days={localizedDays.map((day) => day.date)} />
        </div>
      </div>
    </div>
  );
};
export const MonthView = () => {
  const { startDate } = useCalendar();
  const t = useT();

  // Use dayjs to get localized day names
  const localizedDays = useMemo(() => {
    const currentLanguage = i18next.resolvedLanguage || 'en';
    const days = [];
    for (let i = 1; i <= 7; i++) {
      days.push(dayjs().locale(currentLanguage).day(i).format('dddd'));
    }
    return days;
  }, [i18next.resolvedLanguage]);

  const calendarDays = useMemo(() => {
    const monthStart = newDayjs(startDate);
    const currentMonth = monthStart.month();

    const startOfMonth = monthStart.startOf('month');

    // Calculate the day offset for Monday (isoWeekday() returns 1 for Monday)
    const startDayOfWeek = startOfMonth.isoWeekday(); // 1 for Monday, 7 for Sunday
    const daysBeforeMonth = startDayOfWeek - 1; // Days to show from the previous month

    // Get the start date (Monday of the first week that includes this month)
    const calendarStartDate = startOfMonth.subtract(daysBeforeMonth, 'day');

    // Create an array to hold the calendar days (6 weeks * 7 days = 42 days max)
    const calendarDays = [];
    let currentDay = calendarStartDate;
    for (let i = 0; i < 42; i++) {
      let label = 'current-month';
      if (currentDay.month() < currentMonth) label = 'previous-month';
      if (currentDay.month() > currentMonth) label = 'next-month';
      calendarDays.push({
        day: currentDay,
        label,
      });

      // Move to the next day
      currentDay = currentDay.add(1, 'day');
    }
    return calendarDays;
  }, [startDate]);

  return (
    <div className="flex flex-col text-textColor flex-1 phone:hidden">
      <div className="flex-1 flex relative">
        <div tabIndex={0} aria-label={t('month', 'Month')} className="launches-calendar-grid grid grid-cols-7 grid-rows-[62px_auto] gap-[6px] rounded-[18px] absolute inset-s-0 top-0 overflow-auto w-full h-full border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.9),rgba(10,14,26,0.94))] p-[6px] shadow-[0_28px_80px_rgba(2,6,23,0.28)] backdrop-blur-xl scrollbar scrollbar-thumb-tableBorder scrollbar-track-secondary">
          {localizedDays.map((day) => (
            <div
              key={day}
              className="launches-calendar-header z-20 p-2 flex justify-center items-center flex-col h-[62px] rounded-[14px] border border-white/8 bg-[rgba(15,23,42,0.82)] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] sticky top-0 backdrop-blur-xl"
            >
              <div className="text-[13px] font-semibold uppercase tracking-[0.08em] text-textColor/70">
                {day}
              </div>
            </div>
          ))}
          {calendarDays.map((date, index) => (
            <div
              key={index}
              className="text-center items-center justify-center flex"
            >
              <CalendarColumn
                getDate={newDayjs(date.day).endOf('day')}
                randomHour={true}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
export const ListView = () => {
  const t = useT();
  const user = useUser();
  const { integrations, loading, listPosts, listState } = useCalendar();
  const emptyMessage =
    listState === 'scheduled'
      ? t('no_upcoming_posts', 'No upcoming posts scheduled')
      : listState === 'draft'
      ? t('no_draft_posts', 'No draft posts')
      : listState === 'published'
      ? t('no_published_posts', 'No published posts')
      : t('no_posts', 'No posts');

  // Use shared post actions hook
  const { editPost, deletePost, copyDebugJson, openStatistics, openMissingRelease } =
    usePostActions();

  // Group posts by date
  const groupedPosts = useMemo(() => {
    const groups: { [key: string]: any[] } = {};
    listPosts.forEach((post) => {
      const dateKey = fromUtc(post.publishDate).format('YYYY-MM-DD');
      if (!groups[dateKey]) {
        groups[dateKey] = [];
      }
      groups[dateKey].push(post);
    });
    return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
  }, [listPosts]);

  // Each state has a key of its own. Without one the small "Loading" line
  // and the list were the same element to the browser, and the list arriving
  // counted as that line jumping across the page (a layout shift of 0.13).
  if (loading) {
    return (
      <div
        key="loading"
        className="flex flex-col flex-1 items-center justify-center"
      >
        <div className="text-textColor">{t('loading', 'Loading')}</div>
      </div>
    );
  }

  if (listPosts.length === 0) {
    return (
      <div
        key="empty"
        className="flex flex-col flex-1 items-center justify-center"
      >
        <div className="text-textColor text-[16px]">{emptyMessage}</div>
      </div>
    );
  }

  return (
    <div key="list" className="flex flex-col gap-[10px] flex-1 relative">
      <div className="absolute inset-s-0 top-0 w-full h-full flex flex-col overflow-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor">
        {groupedPosts.map(([dateKey, datePosts]) => (
          <Fragment key={dateKey}>
            <div className="text-center text-[14px] min-h-[21px] text-textColor font-medium mt-[10px]">
              {newDayjs(dateKey).format(
                isUSCitizen() ? 'dddd, MMMM D, YYYY' : 'dddd, D MMMM YYYY'
              )}
            </div>
            <div className="flex flex-col gap-[10px] mb-[20px] px-[10px]">
              {datePosts.map((post) => (
                <CalendarItem
                  key={post.id}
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
                  showTime={true}
                />
              ))}
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
};

export const Calendar = () => {
  const { display } = useCalendar();
  return (
    <>
      {display === 'list' ? (
        <ListView />
      ) : display === 'day' ? (
        <DayView />
      ) : display === 'week' ? (
        <WeekView />
      ) : (
        <MonthView />
      )}
    </>
  );
};
export const CalendarColumn: FC<{
  getDate: dayjs.Dayjs;
  randomHour?: boolean;
}> = memo((props) => {
  const t = useT();

  const { getDate, randomHour } = props;
  const user = useUser();
  const {
    integrations,
    posts,
    postDates,
    changeDate,
    startMove,
    revertDate,
    display,
    reloadCalendarView,
    composerDefaults,
    loading,
    currentHour,
  } = useCalendar();
  const modal = useModals();
  const fetch = useFetch();
  const toaster = useToaster();

  // Use shared post actions hook
  const { editPost, deletePost, copyDebugJson, openStatistics, openMissingRelease } =
    usePostActions();
  const postList = useMemo(() => {
    if (display === 'week') {
      const start = getDate.startOf('hour').valueOf();
      const end = getDate.endOf('hour').valueOf();
      return posts.filter((post) => {
        const time = postDates.get(post).valueOf();
        return time >= start && time < end;
      });
    }
    const format = display === 'day' ? 'YYYY-MM-DD HH:mm' : 'DD/MM/YYYY';
    const cell = getDate.format(format);
    return posts.filter(
      (post) => postDates.get(post).format(format) === cell
    );
  }, [posts, postDates, display, getDate]);
  const [showAll, setShowAll] = useState(false);
  const showAllFunc = useCallback(() => {
    setShowAll(true);
  }, []);
  const showLessFunc = useCallback(() => {
    setShowAll(false);
  }, []);
  const list = useMemo(() => {
    if (showAll) {
      return postList;
    }
    return postList.slice(0, 3);
  }, [postList, showAll]);

  // currentHour comes from one shared clock, so the hours that pass get
  // blocked while the calendar stays open. Each cell had its own timer, and
  // `setNum(num + 1)` read a stale `num`, so a cell went past at most once.
  const isBeforeNow = useMemo(
    () => getDate.startOf('hour').isBefore(currentHour),
    [getDate, currentHour]
  );
  const [{ canDrop }, drop] = useDrop(
    () => ({
      accept: 'post',
      drop: async (item: any) => {
        if (isBeforeNow) return;

        // Find the post to check its state
        const post = posts.find((p) => p.id === item.id);
        let action: 'schedule' | 'update' = 'schedule';

        // Check if post is already published or queued in the past
        if (
          post &&
          (post.state === 'PUBLISHED' ||
            (post.state === 'QUEUE' &&
              dayjs().isAfter(dayjs.utc(post.publishDate))))
        ) {
          const whatToDo = await new Promise<'schedule' | 'update' | 'cancel'>(
            (resolve) => {
              modal.openModal({
                title: t('what_do_you_want_to_do', 'What do you want to do?'),
                children: (
                  <div className="flex flex-col">
                    <div className="text-[20px] mb-[20px]">
                      {t(
                        'post_already_published_drag',
                        'This post was already published, what do you want to do?'
                      )}
                    </div>
                    <div className="flex w-full gap-[10px]">
                      <div className="flex-1 flex">
                        <Button
                          type="button"
                          className="flex-1"
                          onClick={() => {
                            modal.closeAll();
                            resolve('update');
                          }}
                        >
                          {t(
                            'just_update_post_details',
                            'Just update the post details'
                          )}
                        </Button>
                      </div>
                      <div className="flex-1 flex">
                        <Button
                          type="button"
                          className="flex-1"
                          onClick={() => {
                            modal.closeAll();
                            resolve('schedule');
                          }}
                        >
                          {t('reschedule_post', 'Reschedule the post')}
                        </Button>
                      </div>
                    </div>
                  </div>
                ),
                onClose: () => resolve('cancel'),
              });
            }
          );

          if (whatToDo === 'cancel') {
            return;
          }
          action = whatToDo;
        }

        // A Month cell stands for the whole day (its date is the day's end):
        // the post keeps its own time of day there instead of moving to 23:59.
        // A time already gone, the current hour's cell included, goes to the
        // next full hour: a queued post dropped on a past time was published
        // at once.
        const target = dropTarget(
          getDate,
          post?.publishDate,
          !!randomHour,
          newDayjs()
        );

        const move = startMove(item.id);
        if (!item.interval) {
          changeDate(item.id, target);
        }
        // 403, 429 and 5xx are answered by the app-wide fetch (a toast) and
        // come back as a rejection, and a dropped connection rejects too:
        // the tile stayed at the new time while the post kept the old one
        // and went out then. Every failure puts the tile back.
        let status: number;
        let moved: Response;
        try {
          moved = await fetch(`/posts/${item.id}/date`, {
            method: 'PUT',
            body: JSON.stringify({
              date: target.utc().format('YYYY-MM-DDTHH:mm:ss'),
              action,
              // A published post asks first (above); without the flag the
              // server refuses to put it back in the queue. No effect on
              // queued posts.
              ...(action === 'schedule' ? { republish: true } : {}),
            }),
          });
          status = moved.status;
        } catch (e) {
          revertDate(item.id, move);
          reloadCalendarView();
          if (!isFetchHandledError(e)) {
            toaster.show(
              t(
                'post_move_failed',
                'The post was not moved. Check your connection and try again.'
              ),
              'warning'
            );
          }
          return;
        }
        // Refused (the post deleted in another tab, a 404): the tile was
        // already moved here and stayed there as if saved.
        if (status >= 400) {
          revertDate(item.id, move);
          reloadCalendarView();
          return;
        }
        if (status !== 500) {
          if (item.interval || action === 'schedule') {
            reloadCalendarView();
            return;
          }
          return;
        }
      },
      collect: (monitor) => ({
        canDrop: isBeforeNow
          ? false
          : !!monitor.canDrop() && !!monitor.isOver(),
      }),
    }),
    [posts, isBeforeNow]
  );

  const addModal = useCallback(async () => {
    const { sets, signature } = await composerDefaults();
    const set: any = !sets.length
      ? undefined
      : await new Promise((resolve) => {
          modal.openModal({
            title: t('select_set', 'Select a Set'),
            closeOnClickOutside: true,
            askClose: false,
            closeOnEscape: true,
            withCloseButton: true,
            onClose: () => resolve('exit'),
            children: (
              <SetSelectionModal
                sets={sets}
                onSelect={(selectedSet) => {
                  resolve(selectedSet);
                  modal.closeAll();
                }}
                onContinueWithoutSet={() => {
                  resolve(undefined);
                  modal.closeAll();
                }}
              />
            ),
          });
        });

    if (set === 'exit') return;

    modal.openModal({
      id: 'add-edit-modal',
      ariaLabel: t('post_editor', 'Post editor'),
      closeOnClickOutside: false,
      removeLayout: true,
      closeOnEscape: false,
      withCloseButton: false,
      askClose: true,
      fullScreen: true,
      classNames: {
        modal: 'w-full max-w-[1400px] text-textColor',
      },
      children: (
        <AddEditModal
          allIntegrations={integrations.map((p) => ({
            ...p,
          }))}
          integrations={integrations.slice(0).map((p) => ({
            ...p,
          }))}
          mutate={reloadCalendarView}
          {...(signature?.id && !set
            ? {
                onlyValues: [
                  {
                    content: '\n' + signature.content,
                  },
                ],
              }
            : {})}
          // A month cell used to open at a random hour of the day; now the
          // channels' earliest posting time that day.
          date={cellPostDate(
            getDate,
            !!randomHour,
            integrations.flatMap((p) =>
              (p.time || []).map((slot: any) =>
                postingMinutesInZone(
                  slot,
                  getDate.format('YYYY-MM-DD'),
                  getTimezone()
                )
              )
            ),
            newDayjs()
          )}
          {...(set?.content ? { set: safeJsonParse<any>(set.content, undefined) } : {})}
          reopenModal={() => ({})}
        />
      ),
      size: '80%',
    });
  }, [integrations, getDate, composerDefaults]);

  const addProvider = useAddProvider();
  return (
    <div
      className={clsx(
        'flex flex-col w-full min-h-full relative',
        isBeforeNow && 'repeated-strip',
        loading && 'animate-pulse',
        isBeforeNow
          ? 'cursor-not-allowed'
          : 'border border-white/5 rounded-[8px]'
      )}
      ref={drop as any}
      // The slot a dragged post lands in, for tests.
      data-slot={getDate.format('YYYY-MM-DDTHH:mm')}
    >
      {display === 'month' && (
        <div className="pt-[3px] text-[14px] flex justify-center">
          {/* every day number has the same box, so only today's is filled */}
          <div
            className={clsx(
              'h-[24px] min-w-[24px] px-[5px] rounded-[6px] flex items-center justify-center',
              getDate.isSame(currentHour, 'day') &&
                'bg-[#38bdf8] text-[#06222e] font-semibold'
            )}
          >
            {getDate.date()}
          </div>
        </div>
      )}
      <div
        className={clsx(
          'relative flex flex-col flex-1 text-white rounded-[8px] min-h-[70px]',
          canDrop && 'border border-[#38bdf8] bg-[rgba(56,189,248,0.06)]'
        )}
      >
        <div
          className={clsx(
            'flex-col text-[12px] pointer w-full flex scrollbar scrollbar-thumb-tableBorder scrollbar-track-secondary',
            isBeforeNow ? 'flex-1' : 'cursor-pointer',
            isBeforeNow && postList.length === 0 && 'col-calendar'
          )}
        >
          {loading && (
            <div className="h-full w-full p-[5px] animate-pulse absolute left-0 top-0 z-50">
              <div className="h-full w-full rounded-[10px] bg-[rgba(15,23,42,0.8)]" />
            </div>
          )}
          {list.map((post) => (
            <div
              key={post.id}
              className={clsx(
                'text-textColor p-[2.5px] relative flex flex-col justify-center items-center'
              )}
            >
              <div className="relative w-full flex flex-col items-center p-[2.5px]">
                <CalendarItem
                  display={display as 'day' | 'week' | 'month'}
                  showTime={display === 'week'}
                  isBeforeNow={isBeforeNow}
                  date={getDate}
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
            </div>
          ))}
          {/* Buttons, not divs: Tab never reached them. */}
          {!showAll && postList.length > 3 && (
            <button
              type="button"
              className="text-center hover:underline py-[5px] text-textColor w-full"
              onClick={showAllFunc}
            >
              {t('show_more', '+ Show more')} ({postList.length - 3})
            </button>
          )}
          {showAll && postList.length > 3 && (
            <button
              type="button"
              className="text-center hover:underline py-[5px] text-textColor w-full"
              onClick={showLessFunc}
            >
              {t('show_less', '- Show less')}
            </button>
          )}
        </div>
        {!isBeforeNow && (
          <div
            // Reachable from the keyboard too; named by the
            // slot, so a screen reader hears where the post would go.
            role="button"
            tabIndex={0}
            aria-label={`${t('add_post_in_slot', 'Add post')}: ${getDate.format(
              display === 'month' ? 'L' : 'L HH:mm'
            )}`}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                (integrations.length ? addModal : addProvider)();
              }
            }}
            className="pb-[2.5px] px-[5px] flex-1 flex"
            onClick={integrations.length ? addModal : addProvider}
          >
            <div
              className={clsx(
                display === ('month' as any)
                  ? 'flex-1 min-h-[40px] w-full'
                  : !postList.length
                  ? 'min-h-full w-full p-[5px]'
                  : 'min-h-[40px] w-full',
                'flex items-center justify-center cursor-pointer pb-[2.5px]'
              )}
            >
              {display !== 'day' && (
                <div className="group/add w-full h-full flex justify-center items-center">
                  <div className="flex justify-center items-center w-[34px] h-[34px] rounded-[10px] border border-white/10 text-newTextColor/40 text-[22px] leading-none opacity-0 transition-all duration-150 group-hover/add:opacity-100 group-hover/add:border-[rgba(56,189,248,0.5)] group-hover/add:bg-[rgba(56,189,248,0.16)] group-hover/add:text-[#38bdf8]">
                    +
                  </div>
                </div>
              )}
              {display === 'day' && (
                <div className="w-full h-full rounded-[10px] py-[10px] flex-wrap hover:border hover:border-seventh flex justify-center items-center gap-[20px] opacity-30 grayscale hover:grayscale-0 hover:opacity-100">
                  {integrations.map((selectedIntegrations) => (
                    <div
                      className="relative"
                      // By channel: two channels of one platform shared
                      // the platform's key (upstream d36b23c95).
                      key={selectedIntegrations.id}
                    >
                      <div
                        className={clsx(
                          'relative w-[34px] h-[34px] rounded-[8px] flex justify-center items-center filter transition-all duration-500'
                        )}
                      >
                        <SafeImage
                          src={
                            selectedIntegrations.picture || '/no-picture.jpg'
                          }
                          className="rounded-[8px]"
                          alt={selectedIntegrations.identifier}
                          width={32}
                          height={32}
                        />
                        {selectedIntegrations.identifier === 'youtube' ? (
                          <img
                            alt=""
                            src="/icons/platforms/youtube.svg"
                            className="absolute z-10 bottom-[-5px] inset-e-[-5px]"
                            width={20}
                          />
                        ) : (
                          <SafeImage
                            src={`/icons/platforms/${selectedIntegrations.identifier}.png`}
                            className="rounded-[8px] absolute z-10 bottom-[-5px] inset-e-[-5px] border border-fifth"
                            alt={selectedIntegrations.identifier}
                            width={20}
                            height={20}
                          />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

// Brand colour for a post's top bar, keyed by platform. Unknown platforms fall
// back to the default accent (bg-btnPrimary); a user-defined tag colour always
// takes priority over this.
const PLATFORM_BAR_BG: Record<string, string> = {
  facebook: '#1877F2',
  instagram: 'linear-gradient(135deg, #F58529, #DD2A7B, #8134AF)',
  'instagram-standalone': 'linear-gradient(135deg, #F58529, #DD2A7B, #8134AF)',
  linkedin: '#0A66C2',
  'linkedin-page': '#0A66C2',
  tiktok: '#FE2C55',
  youtube: '#FF0000',
  x: '#1D9BF0',
  threads: '#7C3AED',
  pinterest: '#E60023',
  bluesky: '#0085FF',
  mastodon: '#6364FF',
  reddit: '#FF4500',
  telegram: '#26A5E4',
  discord: '#5865F2',
  slack: '#611F69',
  nostr: '#8E44EC',
  warpcast: '#855DCD',
  vk: '#0077FF',
};
const platformBarBg = (identifier?: string) =>
  (identifier && PLATFORM_BAR_BG[identifier]) || undefined;

export const CalendarItem: FC<{
  date: dayjs.Dayjs;
  isBeforeNow: boolean;
  editPost: () => void;
  duplicatePost: () => void;
  copyDebugJson?: () => void;
  deletePost: () => void;
  statistics: () => void;
  missingRelease?: () => void;
  integrations: Integrations[];
  state: State;
  display: 'day' | 'week' | 'month';
  showTime?: boolean;
  post: Post & {
    integration: Integration;
    tags: {
      tag: Tags;
    }[];
  };
}> = memo((props) => {
  const t = useT();
  const {
    editPost,
    statistics,
    duplicatePost,
    copyDebugJson,
    post,
    date,
    isBeforeNow,
    state,
    display,
    deletePost,
    showTime,
    missingRelease,
  } = props;
  const hasTags = !!post?.tags?.length;
  const { disableXAnalytics } = useVariables();
  const user = useUser();
  const showCreationMethodBadge =
    user?.impersonate &&
    post.creationMethod &&
    post.creationMethod !== 'UNKNOWN';
  const preview = useCallback(() => {
    window.open(`/p/` + post.id + '?share=true', '_blank');
  }, [post]);
  const published = firstReleaseUrl(post.releaseURL);
  const hasStatistics =
    !!post.releaseId &&
    !(post.integration?.providerIdentifier === 'x' && disableXAnalytics);
  // The same actions as the icons below, for a tablet (PostTileMenu).
  const touchActions: PostTileAction[] = [
    ...(copyDebugJson
      ? [
          {
            label: t('copy_debug_json', 'Copy Debug JSON'),
            icon: <CopyDebug />,
            run: copyDebugJson,
          },
        ]
      : []),
    ...((state === 'PUBLISHED' || state === 'ERROR') && !post.intervalInDays && published
      ? [
          {
            label: t('open_post_on_platform', 'Open the published post'),
            icon: <OpenPublished />,
            run: () => window.open(published, '_blank', 'noopener,noreferrer'),
          },
        ]
      : []),
    ...(hasStatistics && (post.releaseId !== 'missing' || missingRelease)
      ? [
          {
            label: t('post_statistics', 'Post Statistics'),
            icon: <Statistics />,
            run: post.releaseId === 'missing' ? missingRelease! : statistics,
          },
        ]
      : []),
    { label: t('preview_post', 'Preview Post'), icon: <Preview />, run: preview },
    { label: t('duplicate_post', 'Duplicate Post'), icon: <Duplicate />, run: duplicatePost },
    { label: t('delete_post', 'Delete Post'), icon: <DeletePost />, run: deletePost },
  ];
  const [{ opacity }, dragRef] = useDrag(
    () => ({
      type: 'post',
      item: {
        id: post.id,
        interval: !!post.intervalInDays,
        date,
      },
      collect: (monitor) => ({
        opacity: monitor.isDragging() ? 0 : 1,
      }),
    }),
    []
  );
  return (
    <div
      // @ts-expect-error react-dnd connector ref isn't assignable to React's Ref
      ref={dragRef}
      className={clsx(
        'w-full flex h-full flex-1 flex-col group @container',
        'relative',
        state === 'ERROR' && 'rounded-[10px] ring-2 ring-red-500',
        state === 'PUBLISHED' && 'rounded-[10px] ring-2 ring-green-500'
      )}
      style={{
        opacity,
      }}
    >
      {state === 'ERROR' && (
        // A button with the error as its name: the reason was hover-only,
        // so a keyboard or screen-reader user saw a red ring
        // and nothing else.
        <button
          type="button"
          // 24 px: the smallest target WCAG 2.5.8 allows (axe target-size).
          className="absolute top-[-8px] inset-s-[-8px] z-16 w-[24px] h-[24px] rounded-full bg-red-500 flex items-center justify-center text-white text-[12px] font-bold cursor-pointer"
          aria-label={`${t('post_failed', 'Failed')}: ${
            post.error ||
            t('post_error_generic', 'An error occurred while publishing this post')
          }`}
          data-tooltip-id="tooltip"
          data-tooltip-class-name="max-w-[400px]! wrap-break-word"
          data-tooltip-content={post.error || 'An error occurred while publishing this post'}
        >
          !
        </button>
      )}
      {state === 'PUBLISHED' && (
        <div
          className="absolute top-[-6px] inset-s-[-6px] z-16 w-[18px] h-[18px] rounded-full bg-green-500 flex items-center justify-center text-white text-[11px] font-bold"
          data-tooltip-id="tooltip"
          data-tooltip-content={t('post_published', 'Published')}
          aria-hidden="true"
        >
          ✓
        </div>
      )}
      {showCreationMethodBadge && (
        <div className="absolute bottom-[-4px] right-[-4px] z-10">
          <CreationMethodBadge
            creationMethod={post.creationMethod}
            ringColor="var(--new-bgColor)"
          />
        </div>
      )}
      <div
        className={clsx(
          'text-white text-[11px] w-full rounded-tr-[10px] rounded-tl-[10px] flex items-center justify-center gap-[10px] px-[5px] bg-btnPrimary overflow-hidden transition-all duration-150',
          // Without tags this used to be a fat empty colour block. Render it as
          // a thin platform-coloured accent instead, and expand it on hover so
          // the post's action icons still appear. A phone has no hover, so
          // there the bar is always open: Preview, Duplicate and Delete could
          // not be reached by touch. A tablet has no hover either, but its
          // narrow day columns have no room for the icons: see PostTileMenu.
          hasTags
            ? 'h-[24px] min-h-[24px] max-h-[24px]'
            : 'h-[6px] min-h-[6px] max-h-[6px] phone:h-[24px] phone:min-h-[24px] phone:max-h-[24px] touch:h-[24px] touch:min-h-[24px] touch:max-h-[24px] group-hover:h-[24px] group-hover:min-h-[24px] group-hover:max-h-[24px] group-focus-within:h-[24px] group-focus-within:min-h-[24px] group-focus-within:max-h-[24px]'
        )}
        style={{
          background:
            post?.tags?.[0]?.tag?.color ||
            platformBarBg(post?.integration?.providerIdentifier),
        }}
      >
        <div
          className={clsx(
            post?.tags?.[0]?.tag?.color ? 'text-shadow-tags' : '',
            'group-hover:hidden group-focus-within:hidden cursor-pointer'
          )}
        >
          {(post?.tags ?? []).map((p) => p.tag.name).join(', ')}
        </div>
        {copyDebugJson && (
          <button
            className={clsx(
              'hidden group-hover:block group-focus-within:block phone:block touch:hidden! hover:underline cursor-pointer',
              post?.tags?.[0]?.tag?.color && 'text-shadow-tags'
            )}
            type="button"
          aria-label={t('copy_debug_json', 'Copy Debug JSON')}
          onClick={copyDebugJson}
          >
            <CopyDebug />
          </button>
        )}
        {(state === 'PUBLISHED' || state === 'ERROR') &&
          !post.intervalInDays &&
          firstReleaseUrl(post.releaseURL) && (
            <button
              className={clsx(
                'hidden group-hover:block group-focus-within:block phone:block touch:hidden! hover:underline cursor-pointer',
                post?.tags?.[0]?.tag?.color && 'text-shadow-tags'
              )}
              type="button"
              aria-label={t('open_post_on_platform', 'Open the published post')}
              data-tooltip-id="tooltip"
              data-tooltip-content={t('open_post_on_platform', 'Open the published post')}
              onClick={() =>
                window.open(
                  firstReleaseUrl(post.releaseURL)!,
                  '_blank',
                  'noopener,noreferrer'
                )
              }
            >
              <OpenPublished />
            </button>
          )}{' '}
        {(post.integration?.providerIdentifier === 'x' && disableXAnalytics) ||
        !post.releaseId ? (
          <></>
        ) : post.releaseId === 'missing' && missingRelease ? (
          <button
            className={clsx(
              'hidden group-hover:block group-focus-within:block phone:block touch:hidden! hover:underline cursor-pointer',
              post?.tags?.[0]?.tag?.color && 'text-shadow-tags'
            )}
            type="button"
          aria-label={t('post_statistics', 'Post Statistics')}
          onClick={missingRelease}
          >
            <Statistics />
          </button>
        ) : post.releaseId !== 'missing' ? (
          <button
            className={clsx(
              'hidden group-hover:block group-focus-within:block phone:block touch:hidden! hover:underline cursor-pointer',
              post?.tags?.[0]?.tag?.color && 'text-shadow-tags'
            )}
            type="button"
          aria-label={t('post_statistics', 'Post Statistics')}
          onClick={statistics}
          >
            <Statistics />
          </button>
        ) : (
          <></>
        )}{' '}
        <button
          className={clsx(
            'hidden group-hover:block group-focus-within:block phone:block touch:hidden! hover:underline cursor-pointer',
            post?.tags?.[0]?.tag?.color && 'text-shadow-tags'
          )}
          type="button"
        aria-label={t('preview_post', 'Preview Post')}
        onClick={preview}
        >
          <Preview />
        </button>
        {/* Delete last, after Preview and Duplicate (upstream adf1a8f5). */}
        <button
          className={clsx(
            'hidden group-hover:block group-focus-within:block phone:block touch:hidden! hover:underline cursor-pointer',
            post?.tags?.[0]?.tag?.color && 'text-shadow-tags'
          )}
          type="button"
        aria-label={t('duplicate_post', 'Duplicate Post')}
        onClick={duplicatePost}
        >
          <Duplicate />
        </button>
        <button
          className={clsx(
            'hidden group-hover:block group-focus-within:block phone:block touch:hidden! hover:underline cursor-pointer',
            post?.tags?.[0]?.tag?.color && 'text-shadow-tags'
          )}
          type="button"
        aria-label={t('delete_post', 'Delete Post')}
        onClick={deletePost}
        >
          {/* The bar takes the colour of the channel or of the tag, and a
              red icon on YouTube's red bar could not be seen. The icon sits
              on its own white chip, so it reads on any bar. */}
          <span className="flex items-center justify-center w-[18px] h-[18px] rounded-[4px] bg-white text-red-600">
            <DeletePost />
          </span>
        </button>
        <PostTileMenu actions={touchActions} />
      </div>
      {/* Opens the post from the keyboard too (Enter or Space); it was a div
          that only a mouse could reach. Named from its content: "Open
          post:", the channel (the avatar's alt), then the text on screen. A
          name of its own ("Open post: <channel>") left out what the tile
          shows, so voice control could not reach it by what the customer
          sees (WCAG 2.5.3). */}
      <div
        role="button"
        tabIndex={0}
        onClick={editPost}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            editPost();
          }
        }}
        className={clsx(
          // A day's column on a tablet is about 50 px: picture, text and time
          // go under each other there, or they run into the next day.
          '@max-[90px]:flex-col @max-[90px]:gap-[2px] @max-[90px]:p-[4px] @max-[90px]:text-[11px]',
          'launches-post-tile gap-[5px] w-full flex h-full flex-1 rounded-br-[10px] rounded-bl-[10px] p-[8px] text-[14px] bg-[rgba(15,23,42,0.92)] transition-all hover:bg-[rgba(30,41,59,0.95)]',
          'relative',
          isBeforeNow && 'grayscale!'
        )}
      >
        <span className="sr-only">{t('open_post', 'Open post')}:</span>
        <div className={clsx('relative min-w-[20px] @max-[90px]:w-[20px]')}>
          <img
            alt={post.integration?.name || ''}
            className="w-[20px] h-[20px] rounded-[8px]"
            src={post.integration?.picture || '/no-picture.jpg'}
          />
          <img
            alt=""
            className="w-[12px] h-[12px] rounded-[8px] absolute z-10 top-[10px] inset-e-0 border border-fifth"
            src={`/icons/platforms/${post.integration?.providerIdentifier}.png`}
          />
        </div>
        <div className="w-full min-w-0 flex-1 flex flex-col min-h-[40px]">
          <div className="text-start">
            {state === 'DRAFT' ? t('draft', 'Draft') + ': ' : ''}
            {/* the rings say it to the eye; this says it to the name */}
            {state === 'ERROR' && (
              <span className="sr-only">{t('post_failed', 'Failed')}: </span>
            )}
            {state === 'PUBLISHED' && (
              <span className="sr-only">{t('post_published', 'Published')}: </span>
            )}
          </div>
          <div className="w-full relative">
            <div className="absolute top-0 inset-s-0 w-full text-ellipsis wrap-break-word line-clamp-1 text-start">
              {stripHtmlValidation('none', post.content, false, true, false) ||
                t('no_content', 'no content')}
            </div>
          </div>
          {(state === 'DRAFT' || state === 'QUEUE') && (
            <ReviewSign
              postId={post.id}
              className="mt-[20px] text-[11px] text-textColor/80"
            />
          )}
        </div>
        {showTime && (
          <div className="text-textColor/50 text-[12px] @max-[90px]:text-[11px] whitespace-nowrap flex items-center">
            {fromUtc(post.publishDate).format(isUSCitizen() ? 'hh:mm A' : 'HH:mm')}
          </div>
        )}
      </div>
    </div>
  );
});
const CopyDebug = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('copy_debug_json', 'Copy Debug JSON')}
    >
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
};
const Duplicate = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 32 32"
      fill="none"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('duplicate_post', 'Duplicate Post')}
    >
      <path
        d="M27 5H9C8.46957 5 7.96086 5.21071 7.58579 5.58579C7.21071 5.96086 7 6.46957 7 7V9H5C4.46957 9 3.96086 9.21071 3.58579 9.58579C3.21071 9.96086 3 10.4696 3 11V25C3 25.5304 3.21071 26.0391 3.58579 26.4142C3.96086 26.7893 4.46957 27 5 27H23C23.5304 27 24.0391 26.7893 24.4142 26.4142C24.7893 26.0391 25 25.5304 25 25V23H27C27.5304 23 28.0391 22.7893 28.4142 22.4142C28.7893 22.0391 29 21.5304 29 21V7C29 6.46957 28.7893 5.96086 28.4142 5.58579C28.0391 5.21071 27.5304 5 27 5ZM23 11V13H5V11H23ZM23 25H5V15H23V25ZM27 21H25V11C25 10.4696 24.7893 9.96086 24.4142 9.58579C24.0391 9.21071 23.5304 9 23 9H9V7H27V21Z"
        fill="currentColor"
      />
    </svg>
  );
};
// A post sent to several targets (subreddits, communities) keeps their URLs
// comma-separated; open the first. Only web links: releaseURL comes from the
// platform (upstream e70110fe, 163cfbfb, 9af1eb88).
const firstReleaseUrl = (releaseURL?: string | null) => {
  const first = releaseURL?.split(',')[0]?.trim();
  return first && /^https?:\/\//i.test(first) ? first : null;
};
const OpenPublished = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
const Preview = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 32 32"
      fill="none"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('preview_post', 'Preview Post')}
    >
      <path
        d="M30.9137 15.595C30.87 15.4963 29.8112 13.1475 27.4575 10.7937C24.3212 7.6575 20.36 6 16 6C11.64 6 7.67874 7.6575 4.54249 10.7937C2.18874 13.1475 1.12499 15.5 1.08624 15.595C1.02938 15.7229 1 15.8613 1 16.0012C1 16.1412 1.02938 16.2796 1.08624 16.4075C1.12999 16.5062 2.18874 18.8538 4.54249 21.2075C7.67874 24.3425 11.64 26 16 26C20.36 26 24.3212 24.3425 27.4575 21.2075C29.8112 18.8538 30.87 16.5062 30.9137 16.4075C30.9706 16.2796 31 16.1412 31 16.0012C31 15.8613 30.9706 15.7229 30.9137 15.595ZM16 24C12.1525 24 8.79124 22.6012 6.00874 19.8438C4.86704 18.7084 3.89572 17.4137 3.12499 16C3.89551 14.5862 4.86686 13.2915 6.00874 12.1562C8.79124 9.39875 12.1525 8 16 8C19.8475 8 23.2087 9.39875 25.9912 12.1562C27.1352 13.2912 28.1086 14.5859 28.8812 16C27.98 17.6825 24.0537 24 16 24ZM16 10C14.8133 10 13.6533 10.3519 12.6666 11.0112C11.6799 11.6705 10.9108 12.6075 10.4567 13.7039C10.0026 14.8003 9.88377 16.0067 10.1153 17.1705C10.3468 18.3344 10.9182 19.4035 11.7573 20.2426C12.5965 21.0818 13.6656 21.6532 14.8294 21.8847C15.9933 22.1162 17.1997 21.9974 18.2961 21.5433C19.3924 21.0892 20.3295 20.3201 20.9888 19.3334C21.6481 18.3467 22 17.1867 22 16C21.9983 14.4092 21.3657 12.884 20.2408 11.7592C19.1159 10.6343 17.5908 10.0017 16 10ZM16 20C15.2089 20 14.4355 19.7654 13.7777 19.3259C13.1199 18.8864 12.6072 18.2616 12.3045 17.5307C12.0017 16.7998 11.9225 15.9956 12.0768 15.2196C12.2312 14.4437 12.6122 13.731 13.1716 13.1716C13.731 12.6122 14.4437 12.2312 15.2196 12.0769C15.9956 11.9225 16.7998 12.0017 17.5307 12.3045C18.2616 12.6072 18.8863 13.1199 19.3259 13.7777C19.7654 14.4355 20 15.2089 20 16C20 17.0609 19.5786 18.0783 18.8284 18.8284C18.0783 19.5786 17.0609 20 16 20Z"
        fill="currentColor"
      />
    </svg>
  );
};
export const Statistics = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 32 32"
      fill="none"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('post_statistics', 'Post Statistics')}
    >
      <path
        d="M28 25H27V5C27 4.73478 26.8946 4.48043 26.7071 4.29289C26.5196 4.10536 26.2652 4 26 4H19C18.7348 4 18.4804 4.10536 18.2929 4.29289C18.1054 4.48043 18 4.73478 18 5V10H12C11.7348 10 11.4804 10.1054 11.2929 10.2929C11.1054 10.4804 11 10.7348 11 11V16H6C5.73478 16 5.48043 16.1054 5.29289 16.2929C5.10536 16.4804 5 16.7348 5 17V25H4C3.73478 25 3.48043 25.1054 3.29289 25.2929C3.10536 25.4804 3 25.7348 3 26C3 26.2652 3.10536 26.5196 3.29289 26.7071C3.48043 26.8946 3.73478 27 4 27H28C28.2652 27 28.5196 26.8946 28.7071 26.7071C28.8946 26.5196 29 26.2652 29 26C29 25.7348 28.8946 25.4804 28.7071 25.2929C28.5196 25.1054 28.2652 25 28 25ZM20 6H25V25H20V6ZM13 12H18V25H13V12ZM7 18H11V25H7V18Z"
        fill="currentColor"
      />
    </svg>
  );
};

export const DeletePost = () => {
  const t = useT();
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('delete_post', 'Delete Post')}
    >
      <path
        d="M15 10V18H9V10H15ZM14 4H9.9L8.9 5H6V7H18V5H15L14 4ZM17 8H7V18C7 19.1 7.9 20 9 20H15C16.1 20 17 19.1 17 18V8Z"
        fill="currentColor"
      />
    </svg>
  );
};

export const SetSelectionModal: FC<{
  sets: any[];
  onSelect: (set: any) => void;
  onContinueWithoutSet: () => void;
}> = ({ sets, onSelect, onContinueWithoutSet }) => {
  const t = useT();

  return (
    <div className="flex flex-col gap-4">
      <div className="text-lg font-medium">
        {t('choose_set_or_continue', 'Choose a set or continue without one')}
      </div>

      <div className="flex flex-col gap-2 max-h-60 overflow-y-auto">
        {sets.map((set) => (
          <div
            key={set.id}
            onClick={() => onSelect(set)}
            className="p-3 border border-tableBorder rounded-lg cursor-pointer hover:transition-colors"
          >
            <div className="font-medium">{set.name}</div>
            {set.description && (
              <div className="text-sm text-gray-400 mt-1">
                {set.description}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="flex gap-2 pt-2 border-t border-tableBorder">
        <button
          onClick={onContinueWithoutSet}
          className="flex-1 px-4 py-2 text-textColor rounded-lg hover:transition-colors"
        >
          {t('continue_without_set', 'Continue without set')}
        </button>
      </div>
    </div>
  );
};
