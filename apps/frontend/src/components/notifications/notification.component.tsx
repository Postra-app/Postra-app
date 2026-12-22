'use client';

import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import useSWR from 'swr';
import { FC, useCallback, useState } from 'react';
import clsx from 'clsx';
import { newDayjs } from '@gitroom/frontend/components/layout/set.timezone';
import { useClickAway } from '@uidotdev/usehooks';
import ReactLoading from '@gitroom/frontend/components/layout/loading';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { isUSCitizen } from '@gitroom/frontend/components/launches/helpers/isuscitizen.utils';
import { notificationParts } from '@gitroom/frontend/components/notifications/notification.links';
export const ShowNotification: FC<{
  notification: {
    createdAt: string;
    content: string;
  };
  lastReadNotification: string;
}> = (props) => {
  const { notification } = props;
  const [newNotification] = useState(
    new Date(notification.createdAt) > new Date(props.lastReadNotification)
  );
  const createdAt = newDayjs(notification.createdAt);
  const isWithin24h = newDayjs().diff(createdAt, 'hour') < 24;
  // Settings → Time format, as in the calendar.
  const fullDate = createdAt.format(
    isUSCitizen() ? 'MMM D, YYYY h:mm A' : 'D MMM YYYY, HH:mm'
  );
  return (
    <div
      className={clsx(
        `text-textColor px-[16px] py-[10px] border-b border-tableBorder last:border-b-0 transition-colors`,
        // Unread: bold on a tint of the accent colour, which fades once the
        // list has been open a few seconds. A solid block of another colour
        // read as a different app's popup flashing by.
        newNotification && 'font-bold bg-forth/15 animate-newMessages'
      )}
    >
      {/* Plain text: content can quote user text (post titles), so it is
          never parsed as HTML. */}
      <div className="wrap-break-word">{notificationParts(notification.content)}</div>
      <div
        className="text-[11px] mt-[4px] opacity-60 font-normal"
        title={isWithin24h ? fullDate : undefined}
      >
        {isWithin24h ? createdAt.fromNow() : fullDate}
      </div>
    </div>
  );
};
export const NotificationOpenComponent = () => {
  const fetch = useFetch();
  const loadNotifications = useCallback(async () => {
    return await (await fetch('/notifications/list')).json();
  }, []);
  const t = useT();

  // Every /notifications/list call marks the list as read, so it runs when
  // the popup opens and not again on focus or reconnect (upstream f1a24b5fa).
  const { data, isLoading } = useSWR('notifications', loadNotifications, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    dedupingInterval: 0,
  });
  return (
    <div
      id="notification-popup"
      // 420px anchored to the bell started 61px off the left edge of a 390px
      // phone; there it spans the screen instead.
      className="opacity-0 animate-normalFadeDown mt-[10px] absolute w-[420px] phone:fixed phone:w-auto phone:inset-s-[16px] phone:inset-e-[16px] phone:top-[56px] min-h-[200px] top-full inset-e-0 bg-third text-textColor rounded-[16px] flex flex-col border border-tableBorder z-600"
    >
      <div
        className={`p-[16px] border-b border-tableBorder font-bold`}
      >
        {t('notifications', 'Notifications')}
      </div>

      <div className="flex flex-col max-h-[400px] overflow-y-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor">
        {isLoading && (
          <div className="flex-1 flex justify-center pt-12">
            <ReactLoading type="spin" color="#fff" width={36} height={36} />
          </div>
        )}
        {!isLoading && !data?.notifications?.length && (
          <div className="text-center p-[16px] text-textColor flex-1 flex justify-center items-center mt-[20px]">
            {t('no_notifications', 'No notifications')}
          </div>
        )}
        {!isLoading &&
          (data?.notifications || []).map(
            (
              notification: {
                createdAt: string;
                content: string;
              },
              index: number
            ) => (
              <ShowNotification
                notification={notification}
                lastReadNotification={data.lastReadNotifications}
                key={`notifications_${index}`}
              />
            )
          )}
      </div>
    </div>
  );
};
const NotificationComponent = () => {
  const fetch = useFetch();
  const t = useT();
  const [show, setShow] = useState(false);
  const loadNotifications = useCallback(async () => {
    return await (await fetch('/notifications')).json();
  }, []);
  const { data, mutate } = useSWR('notifications-list', loadNotifications);
  const changeShow = useCallback(() => {
    mutate(
      {
        ...data,
        total: 0,
      },
      {
        revalidate: false,
      }
    );
    setShow(!show);
  }, [show, data]);
  const ref = useClickAway<HTMLDivElement>(() => setShow(false));
  return (
    <div className="relative cursor-pointer select-none" ref={ref}>
      {/* A real button: a div with role="button" and no tabIndex was never
          reached from the keyboard. */}
      <button
        type="button"
        onClick={changeShow}
        // The red dot alone tells a screen reader nothing.
        aria-label={
          data?.total > 0
            ? t('notifications_unread', 'Notifications, {{count}} unread', {
                count: data.total,
              })
            : t('notifications', 'Notifications')
        }
        aria-expanded={show}
        className="flex"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          className="hover:text-newTextColor"
        >
          <path
            d="M14 21H10M18 8C18 6.4087 17.3679 4.88258 16.2427 3.75736C15.1174 2.63214 13.5913 2 12 2C10.4087 2 8.8826 2.63214 7.75738 3.75736C6.63216 4.88258 6.00002 6.4087 6.00002 8C6.00002 11.0902 5.22049 13.206 4.34968 14.6054C3.61515 15.7859 3.24788 16.3761 3.26134 16.5408C3.27626 16.7231 3.31488 16.7926 3.46179 16.9016C3.59448 17 4.19261 17 5.38887 17H18.6112C19.8074 17 20.4056 17 20.5382 16.9016C20.6852 16.7926 20.7238 16.7231 20.7387 16.5408C20.7522 16.3761 20.3849 15.7859 19.6504 14.6054C18.7795 13.206 18 11.0902 18 8Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {data && data.total > 0 && (
            <circle
              cx="17.0625"
              cy="5"
              r="4"
              fill="#FF3EA2"
              stroke="#1A1919"
              strokeWidth="2"
            />
          )}
        </svg>
      </button>
      {show && <NotificationOpenComponent />}
    </div>
  );
};
export default NotificationComponent;
