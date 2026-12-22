'use client';

import { FC, useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Button } from '@gitroom/frontend/components/ui/button';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { getTimezone } from '@gitroom/frontend/components/layout/set.timezone';
import {
  AnnouncementColor,
  afterReading,
  browserStorage,
  canClose,
  readSeen,
  seenKey,
  stillShown,
  writeSeen,
} from '@gitroom/frontend/components/layout/announcement.seen';

interface Announcement {
  id: string;
  title: string;
  description: string;
  color: AnnouncementColor;
  createdAt: string;
}

const colorStyles: Record<AnnouncementColor, { bg: string; hover: string }> = {
  INFO: { bg: 'bg-blue-600', hover: 'hover:bg-blue-500' },
  // White text on amber-600 is 3.2:1.
  WARNING: { bg: 'bg-amber-700', hover: 'hover:bg-amber-600' },
  ERROR: { bg: 'bg-red-600', hover: 'hover:bg-red-500' },
};

const useAnnouncements = () => {
  const fetch = useFetch();
  return useSWR<Announcement[]>(
    '/announcements',
    async () => {
      return (await fetch('/announcements')).json();
    },
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateIfStale: false,
    }
  );
};

const AnnouncementDetail: FC<{
  announcement: Announcement;
  // The first one's title is the window's title already.
  withTitle: boolean;
  close: () => void;
  isAdmin: boolean;
  onDelete: (id: string) => Promise<void>;
}> = ({ announcement, withTitle, close, isAdmin, onDelete }) => {
  const t = useT();
  const [deleting, setDeleting] = useState(false);

  const handleDelete = useCallback(async () => {
    if (
      !(await deleteDialog(
        t(
          'delete_announcement_confirm',
          'Are you sure you want to delete this announcement?'
        ),
        t('yes_delete', 'Yes, delete'),
        t('confirm_delete', 'Confirm Delete'),
        t('no_cancel', 'No, cancel!')
      ))
    ) {
      return;
    }
    setDeleting(true);
    try {
      await onDelete(announcement.id);
      close();
    } finally {
      setDeleting(false);
    }
  }, [announcement.id, onDelete]);

  return (
    <div
      className="flex flex-col gap-[16px]"
      data-testid="announcement-detail"
    >
      {withTitle && (
        <h3 className="text-[18px] font-semibold text-newTextColor">
          {announcement.title}
        </h3>
      )}
      <div className="text-newTextColor/60 text-[13px]">
        {new Date(announcement.createdAt).toLocaleDateString(undefined, {
          timeZone: getTimezone(),
        })}
      </div>
      <div className="whitespace-pre-wrap text-newTextColor">
        {announcement.description}
      </div>
      {isAdmin && (
        <div className="flex justify-end">
          <Button
            onClick={handleDelete}
            loading={deleting}
            className="bg-red-700! rounded-[4px]"
          >
            {t('delete_announcement', 'Delete Announcement')}
          </Button>
        </div>
      )}
    </div>
  );
};

// Every announcement that is on, newest first: the banner says "(+1 more)",
// so the window it opens has to show that one too.
const AnnouncementDetailModal: FC<{
  announcements: Announcement[];
  close: () => void;
  isAdmin: boolean;
  onDelete: (id: string) => Promise<void>;
}> = ({ announcements, close, isAdmin, onDelete }) => (
  <div className="flex flex-col gap-[24px] min-w-[500px] phone:min-w-0">
    {announcements.map((announcement, index) => (
      <div
        key={announcement.id}
        className={
          index ? 'border-t border-white/10 pt-[24px]' : undefined
        }
      >
        <AnnouncementDetail
          announcement={announcement}
          withTitle={index > 0}
          close={close}
          isAdmin={isAdmin}
          onDelete={onDelete}
        />
      </div>
    ))}
  </div>
);

export const AnnouncementBanner: FC = () => {
  const { data: announcements, mutate } = useAnnouncements();
  const user = useUser();
  const fetch = useFetch();
  const { openModal } = useModals();
  const toaster = useToaster();
  const t = useT();
  // Read once it has been opened or closed, and remembered in this browser, so
  // the same news is not above the calendar on every visit until its end date.
  const key = seenKey(user?.id);
  const [seen, setSeen] = useState<string[]>(() =>
    readSeen(key, browserStorage())
  );
  useEffect(() => {
    setSeen(readSeen(key, browserStorage()));
  }, [key]);

  const markRead = useCallback(
    (shown: Announcement[]) => {
      const next = afterReading(shown, seen);
      writeSeen(key, next, browserStorage());
      setSeen(next);
    },
    [seen, key]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      const res = await fetch(`/announcements/${id}`, {
        method: 'DELETE',
      });
      // customFetch does not throw on 4xx, so a failed delete used to refresh
      // the list and leave the announcement in place with no explanation.
      if (!res.ok) {
        toaster.show(
          t(
            'announcement_delete_failed',
            'Failed to delete announcement - it is still visible to users.'
          ),
          'warning'
        );
        return;
      }
      await mutate();
    },
    [fetch, mutate, toaster, t]
  );

  const handleClick = useCallback(
    (all: Announcement[]) => () => {
      markRead(all);
      openModal({
        title: all[0].title,
        children: (close) => (
          <AnnouncementDetailModal
            announcements={all}
            close={close}
            isAdmin={!!user?.isSuperAdmin}
            onDelete={handleDelete}
          />
        ),
      });
    },
    [user?.isSuperAdmin, handleDelete, markRead]
  );

  const shown = stillShown(announcements || [], seen);
  if (!shown.length) return null;

  const latest = shown[0];
  const style = colorStyles[latest.color] || colorStyles.INFO;
  // One cross puts the whole banner away, so it is offered only when
  // everything behind the banner can be put away.
  const closable = shown.every(canClose);

  return (
    // A button: the announcement opened on a mouse click only.
    <>
      <div className="relative flex">
        <button
          type="button"
          className={`${style.bg} ${style.hover} ${
            closable ? 'px-[44px]' : 'px-[16px]'
          } flex-1 text-white py-[8px] text-center cursor-pointer rounded-[8px] text-[14px] font-medium transition-colors`}
          onClick={handleClick(shown)}
        >
          {latest.title}
          {shown.length > 1 && (
            <span className="ml-[8px] font-normal">
              (+{shown.length - 1} {t('more', 'more')})
            </span>
          )}
        </button>
        {closable && (
          <button
            type="button"
            aria-label={t('close', 'Close')}
            data-testid="announcement-close"
            className="absolute end-[6px] top-1/2 -translate-y-1/2 flex h-[28px] w-[28px] items-center justify-center rounded-[6px] text-white/80 hover:bg-white/15 hover:text-white cursor-pointer transition-colors"
            onClick={() => markRead(shown)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M1 1l12 12M13 1L1 13"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </div>
      <style>{`#left-menu {padding-top: ${
        user?.isSuperAdmin ? '100px !important;' : '60px !important;'
      }`}</style>
    </>
  );
};
