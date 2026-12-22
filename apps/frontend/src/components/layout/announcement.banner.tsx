'use client';

import { FC, useCallback, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Button } from '@gitroom/frontend/components/ui/button';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { getTimezone } from '@gitroom/frontend/components/layout/set.timezone';

type AnnouncementColor = 'INFO' | 'WARNING' | 'ERROR';

interface Announcement {
  id: string;
  title: string;
  description: string;
  color: AnnouncementColor;
  createdAt: string;
}

const colorStyles: Record<AnnouncementColor, { bg: string; hover: string }> = {
  INFO: { bg: 'bg-blue-600', hover: 'hover:bg-blue-500' },
  WARNING: { bg: 'bg-amber-600', hover: 'hover:bg-amber-500' },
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
    [user?.isSuperAdmin, handleDelete]
  );

  if (!announcements?.length) return null;

  const latest = announcements[0];
  const style = colorStyles[latest.color] || colorStyles.INFO;

  return (
    // A button: the announcement opened on a mouse click only.
    <>
      <button
        type="button"
        className={`${style.bg} ${style.hover} text-white px-[16px] py-[8px] text-center cursor-pointer rounded-[8px] text-[14px] font-medium transition-colors`}
        onClick={handleClick(announcements)}
      >
        {latest.title}
        {announcements.length > 1 && (
          <span className="ml-[8px] opacity-70">
            (+{announcements.length - 1} {t('more', 'more')})
          </span>
        )}
      </button>
      <style>{`#left-menu {padding-top: ${
        user?.isSuperAdmin ? '100px !important;' : '60px !important;'
      }`}</style>
    </>
  );
};
