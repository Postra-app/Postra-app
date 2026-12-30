'use client';

import { AddProviderButton } from '@gitroom/frontend/components/launches/add.provider.component';
import { connectMessageFromUrl } from '@gitroom/frontend/components/launches/connect.message';
import { FC, useCallback, useEffect, useMemo, useState } from 'react';
import SafeImage from '@gitroom/react/helpers/safe.image';
import { groupBy, orderBy } from 'lodash';
import { planLabel } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { CalendarWeekProvider } from '@gitroom/frontend/components/launches/calendar.context';
import { Filters } from '@gitroom/frontend/components/launches/filters';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { CalendarSkeleton } from '@gitroom/frontend/components/ui/skeleton';
import clsx from 'clsx';
import { useUser } from '../layout/user.context';
import { Menu } from '@gitroom/frontend/components/launches/menu/menu';
import { useRouter, useSearchParams } from 'next/navigation';
import { Integration } from '@prisma/client';
import ImageWithFallback from '@gitroom/react/helpers/image.with.fallback';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useFireEvents } from '@gitroom/helpers/utils/use.fire.events';
import { Calendar } from './calendar';
import { useDrag, useDrop } from 'react-dnd';
import { DNDProvider } from '@gitroom/frontend/components/launches/helpers/dnd.provider';
import { GeneratorComponent } from './generator/generator';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { NewPost } from '@gitroom/frontend/components/launches/new.post';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useIntegrationList } from '@gitroom/frontend/components/launches/helpers/use.integration.list';
import {
  CHANNEL_LIST_RETRY_MS,
  channelListNotLoaded,
} from '@gitroom/frontend/components/launches/helpers/channel.list.state';
import useCookie from 'react-use-cookie';
import { useIsMobile } from '@gitroom/frontend/components/ui/use.is.mobile';
import { Onboarding } from '@gitroom/frontend/components/onboarding/onboarding';
import { useReconnectChannel } from '@gitroom/frontend/components/launches/helpers/use.reconnect.channel';
import {
  clearPendingPostMedia,
  pendingPostMedia,
  stashPendingPostMedia,
} from '@gitroom/frontend/components/launches/pending.post.media';

export const SVGLine = () => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="5"
      height="52"
      viewBox="0 0 5 52"
      fill="none"
      className="rtl:rotate-180"
    >
      <path
        d="M0.5 4C0.5 1.79086 2.29086 0 4.5 0V52C2.29086 52 0.5 50.2091 0.5 48V4Z"
        fill="url(#paint0_linear_1930_1119)"
      />
      <path
        d="M0.5 4C0.5 1.79086 2.29086 0 4.5 0V52C2.29086 52 0.5 50.2091 0.5 48V4Z"
        fill="url(#paint1_radial_1930_1119)"
      />
      <defs>
        <linearGradient
          id="paint0_linear_1930_1119"
          x1="-7"
          y1="-27.7727"
          x2="-2.58929"
          y2="-28.6843"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#38BDF8" />
          <stop offset="1" stopColor="#0EA5E9" />
        </linearGradient>
        <radialGradient
          id="paint1_radial_1930_1119"
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(1.19333 7.45342) rotate(21.2064) scale(16.1503 188.627)"
        >
          <stop stopColor="#A78BFA" />
          <stop offset="1" stopColor="#A78BFA" stopOpacity="0" />
        </radialGradient>
      </defs>
    </svg>
  );
};
interface MenuComponentInterface {
  refreshChannel: (
    integration: Integration & {
      identifier: string;
    }
  ) => () => void;
  collapsed: boolean;
  continueIntegration: (integration: Integration) => () => void;
  totalNonDisabledChannels: number;
  mutate: (shouldReload?: boolean) => void;
  update: (shouldReload: boolean) => void;
}
export const OpenClose: FC<{
  isOpen: boolean;
}> = (props) => {
  const { isOpen } = props;
  return (
    <svg
      width="11"
      height="6"
      viewBox="0 0 22 12"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={clsx(
        'rotate-180 transition-all',
        isOpen ? 'rotate-180' : 'rotate-90'
      )}
    >
      <path
        d="M21.9245 11.3823C21.8489 11.5651 21.7207 11.7213 21.5563 11.8312C21.3919 11.9411 21.1986 11.9998 21.0008 11.9998H1.00079C0.802892 12 0.609399 11.9414 0.444805 11.8315C0.280212 11.7217 0.151917 11.5654 0.076165 11.3826C0.000412494 11.1998 -0.0193921 10.9986 0.0192583 10.8045C0.0579087 10.6104 0.153276 10.4322 0.293288 10.2923L10.2933 0.29231C10.3862 0.199333 10.4964 0.125575 10.6178 0.0752506C10.7392 0.0249263 10.8694 -0.000976562 11.0008 -0.000976562C11.1322 -0.000976562 11.2623 0.0249263 11.3837 0.0752506C11.5051 0.125575 11.6154 0.199333 11.7083 0.29231L21.7083 10.2923C21.8481 10.4322 21.9433 10.6105 21.9818 10.8045C22.0202 10.9985 22.0003 11.1996 21.9245 11.3823Z"
        fill="currentColor"
      />
    </svg>
  );
};
export const MenuGroupComponent: FC<
  MenuComponentInterface & {
    changeItemGroup: (id: string, group: string) => void;
    group: {
      id: string;
      name: string;
      values: Array<
        Integration & {
          identifier: string;
          changeProfilePicture: boolean;
          changeNickName: boolean;
        }
      >;
    };
  }
> = (props) => {
  const {
    group,
    mutate,
    update,
    continueIntegration,
    totalNonDisabledChannels,
    refreshChannel,
    changeItemGroup,
    collapsed,
  } = props;
  const [isOpen, setIsOpen] = useState(
    !!+(localStorage.getItem(group.name + '_isOpen') || '1')
  );
  const changeOpenClose = useCallback(
    (e: any) => {
      setIsOpen(!isOpen);
      localStorage.setItem(group.name + '_isOpen', isOpen ? '0' : '1');
      e.stopPropagation();
    },
    [isOpen]
  );
  const [collectedProps, drop] = useDrop(() => ({
    accept: 'menu',
    drop: (
      item: {
        id: string;
      },
      monitor
    ) => {
      changeItemGroup(item.id, group.id);
    },
    collect: (monitor) => ({
      isOver: !!monitor.isOver(),
    }),
  }));
  return (
    <div
      className="gap-[16px] flex flex-col relative"
      // @ts-expect-error react-dnd connector ref isn't assignable to React's Ref
      ref={drop}
    >
      {collectedProps.isOver && (
        <div className="absolute inset-s-0 top-0 w-full h-full pointer-events-none">
          <div className="w-full h-full inset-s-0 top-0 relative">
            <div className="bg-white/30 w-full h-full p-[8px] box-content rounded-md" />
          </div>
        </div>
      )}
      {!!group.name && (
        <div
          className="flex items-center gap-[5px] cursor-pointer"
          onClick={changeOpenClose}
        >
          <div>
            <OpenClose isOpen={isOpen} />
          </div>
          <div
            className="line-clamp-1"
            {...(collapsed
              ? {
                  'data-tooltip-id': 'tooltip',
                  'data-tooltip-content': group.name,
                }
              : {})}
          >
            {group.name}
          </div>
        </div>
      )}
      <div
        className={clsx(
          'gap-[12px] flex flex-col relative',
          !isOpen && 'hidden'
        )}
      >
        {group.values.map((integration) => (
          <MenuComponent
            collapsed={collapsed}
            key={integration.id}
            integration={integration}
            mutate={mutate}
            continueIntegration={continueIntegration}
            update={update}
            refreshChannel={refreshChannel}
            totalNonDisabledChannels={totalNonDisabledChannels}
          />
        ))}
      </div>
    </div>
  );
};
export const MenuComponent: FC<
  MenuComponentInterface & {
    integration: Integration & {
      identifier: string;
      changeProfilePicture: boolean;
      changeNickName: boolean;
      refreshNeeded?: boolean;
    };
  }
> = (props) => {
  const {
    totalNonDisabledChannels,
    continueIntegration,
    refreshChannel,
    mutate,
    update,
    integration,
    collapsed,
  } = props;
  const user = useUser();
  const t = useT();
  const [collected, drag, dragPreview] = useDrag(() => ({
    type: 'menu',
    item: {
      id: integration.id,
    },
  }));
  return (
    <div
      // @ts-expect-error react-dnd connector ref isn't assignable to React's Ref
      ref={dragPreview}
      {...(integration.refreshNeeded && {
        onClick: refreshChannel(integration),
        'data-tooltip-id': 'tooltip',
        'data-tooltip-content': t(
          'channel_disconnected_click_to_reconnect',
          'Channel disconnected, click to reconnect.'
        ),
      })}
      {...(collapsed
        ? {
            'data-tooltip-id': 'tooltip',
            'data-tooltip-content': integration.name,
          }
        : {})}
      className={clsx(
        'launches-channel-row flex items-center border border-transparent bg-white/3 hover:bg-white/5 hover:border-sky-300/15 group/profile transition-all rounded-[14px] py-[8px]',
        // The narrow column has room for the avatar alone: beside the hover
        // line and the menu it hung out of the row, so the menu goes under it.
        collapsed ? 'flex-col gap-[4px]' : 'gap-[12px] px-[10px]',
        integration.refreshNeeded && 'cursor-pointer'
      )}
    >
      <div
        data-testid="channel-avatar"
        className={clsx(
          'relative gap-[6px] flex justify-center items-center',
          integration.disabled && 'opacity-50'
        )}
      >
        <div className="group-[.sidebar]:hidden h-full w-[4px] rounded-s-[3px] opacity-0 group-hover/profile:opacity-100 transition-opacity">
          <SVGLine />
        </div>
        {(integration.inBetweenSteps || integration.refreshNeeded) && (
          <div
            className="absolute inset-s-0 top-0 w-[39px] h-[46px] cursor-pointer"
            // A channel to reconnect: the row around this badge already
            // reconnects on click. Both did, so one click asked for two
            // authorization URLs and raced two redirects (upstream 3101654fe).
            onClick={
              integration.refreshNeeded
                ? undefined
                : continueIntegration(integration)
            }
          >
            <div className="bg-red-500 w-[15px] h-[15px] rounded-full inset-s-[5px] top-[5px] absolute z-200 text-[10px] flex justify-center items-center">
              !
            </div>
      <div className="bg-primary/60 w-[39px] h-[46px] inset-s-0 top-0 absolute rounded-full z-199" />
          </div>
        )}
        <ImageWithFallback
          fallbackSrc={'/no-picture.jpg'}
          src={integration.picture || '/no-picture.jpg'}
          className="rounded-full min-w-[36px] min-h-[36px]"
          alt=""
          width={36}
          height={36}
        />
        <div className="absolute z-10 bottom-[-2px] inset-e-[-2px] rounded-full bg-primary p-[2px]">
          {integration.identifier === 'youtube' ? (
            <img
              src="/icons/platforms/youtube.svg"
              className="block"
              alt=""
              width={16}
              height={16}
            />
          ) : (
            <SafeImage
              src={`/icons/platforms/${integration.identifier}.png`}
              className="rounded-full block"
              alt=""
              width={16}
              height={16}
            />
          )}
        </div>
      </div>
      <div
        // @ts-expect-error react-dnd connector ref isn't assignable to React's Ref
        ref={drag}
        {...(integration.disabled &&
        totalNonDisabledChannels === user?.totalChannels
          ? {
              'data-tooltip-id': 'tooltip',
              'data-tooltip-content': t(
                'channel_disabled_upgrade_plan',
                'This channel is disabled, please upgrade your plan to enable it.'
              ),
            }
          : {})}
        className={clsx(
          'group-[.sidebar]:hidden flex-1 whitespace-nowrap text-ellipsis overflow-hidden cursor-move',
          integration.disabled && 'opacity-50'
        )}
      >
        {integration.name}
      </div>
      <Menu
        canChangeProfilePicture={integration.changeProfilePicture}
        canChangeNickName={integration.changeNickName}
        refreshChannel={refreshChannel}
        mutate={mutate}
        onChange={update}
        id={integration.id}
        canEnable={
          user?.totalChannels! > totalNonDisabledChannels &&
          integration.disabled
        }
        canDisable={!integration.disabled}
      />
    </div>
  );
};
export const LaunchesComponent = () => {
  const fetch = useFetch();
  const user = useUser();
  const { billingEnabled } = useVariables();
  const router = useRouter();
  const search = useSearchParams();
  const toast = useToaster();
  const fireEvents = useFireEvents();
  const t = useT();
  const [reload, setReload] = useState(false);
  // The calendar's own choice, open until somebody closes it here. It shared
  // one cookie with the agent, analytics, plugs and integrations, so closing
  // the list there closed it in the calendar too.
  const [collapseMenu, setCollapseMenu] = useCookie(
    'calendarChannelsCollapsed',
    '0'
  );
  // On a tablet or a small laptop the full channel column does not fit
  // beside the calendar: it was squeezed to a 40px sliver that cut the
  // channel names and the Create Post button. Below 1100px the column is
  // the narrow one (avatars and icons), whatever the saved choice.
  const narrowScreen = useIsMobile(1099);
  const channelsCollapsed = collapseMenu === '1' || narrowScreen;
  const [mode] = useCookie('mode', 'dark');
  const {
    isLoading,
    data: integrations,
    mutate,
    error: listError,
  } = useIntegrationList();
  const listNotLoaded = channelListNotLoaded(listError, integrations);

  const totalNonDisabledChannels = useMemo(() => {
    return (
      integrations?.filter((integration: any) => !integration.disabled)
        ?.length || 0
    );
  }, [integrations]);
  const changeItemGroup = useCallback(
    async (id: string, group: string) => {
      mutate(
        (integrations || []).map((integration: any) => {
          if (integration.id === id) {
            return {
              ...integration,
              customer: {
                id: group,
              },
            };
          }
          return integration;
        }),
        false
      );
      await fetch(`/integrations/${id}/group`, {
        method: 'PUT',
        body: JSON.stringify({
          group,
        }),
      });
      mutate();
    },
    [integrations]
  );
  const sortedIntegrations = useMemo(() => {
    return orderBy(
      integrations,
      ['type', 'disabled', 'identifier'],
      ['desc', 'asc', 'asc']
    );
  }, [integrations]);
  const menuIntegrations = useMemo(() => {
    return orderBy(
      Object.values(
        groupBy(sortedIntegrations, (o) => o?.customer?.id || '')
      ).map((p) => ({
        name: (p[0].customer?.name || '') as string,
        id: (p[0].customer?.id || '') as string,
        isEmpty: p.length === 0,
        values: orderBy(
          p,
          ['type', 'disabled', 'identifier'],
          ['desc', 'asc', 'asc']
        ),
      })),
      ['isEmpty', 'name'],
      ['desc', 'asc']
    );
  }, [sortedIntegrations]);
  const update = useCallback(async (shouldReload: boolean) => {
    if (shouldReload) {
      setReload(true);
    }
    await mutate();
    if (shouldReload) {
      setReload(false);
    }
  }, []);
  const continueIntegration = useCallback(
    (integration: any) => async () => {
      router.push(
        `/launches?added=${integration.identifier}&continue=${integration.id}`
      );
    },
    []
  );
  // Bluesky, WordPress and Telegram carry a state, not an address: opened
  // as a page it was a 404. One hook for every reconnect.
  const refreshChannel = useReconnectChannel();
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const notice = connectMessageFromUrl(
      search,
      t('channel_connected', 'Channel Connected!')
    );
    if (notice) {
      toast.show(notice.text, notice.kind);
    }
    // Only to our own pages: '*' handed the message to whatever site opened
    // this window.
    if (notice?.kind === 'warning') {
      window?.opener?.postMessage(
        {
          msg: notice.text,
          success: false,
        },
        window.location.origin
      );
    }
    if (search.get('added')) {
      fireEvents('channel_added');
      window?.opener?.postMessage(
        {
          msg: t('channel_added', 'Channel added'),
          success: true,
        },
        window.location.origin
      );
    }
    // Only the OAuth popup closes itself, after it has told its opener. A tab
    // the app opened itself (Go to billing, Help, a post preview) has an
    // opener too, and vanished the moment it reached the calendar: right
    // after paying for a bigger plan.
    if (window.opener && (search.get('added') || search.get('msg'))) {
      window.close();
    }
  }, []);
  // "Use in Post" from Studio with no channel connected: there is no post
  // editor to open yet, so the design waits and the calendar says so.
  const newPostMedia = search.get('newPostMedia');
  const [designWaiting, setDesignWaiting] = useState(false);
  useEffect(() => {
    if (isLoading || listNotLoaded) {
      return;
    }
    if (sortedIntegrations.length > 0) {
      setDesignWaiting(false);
      return;
    }
    if (newPostMedia) {
      stashPendingPostMedia(user?.orgId, newPostMedia);
    }
    setDesignWaiting(!!(newPostMedia || pendingPostMedia(user?.orgId)));
  }, [
    isLoading,
    listNotLoaded,
    sortedIntegrations.length,
    newPostMedia,
    user?.orgId,
  ]);
  const forgetDesign = useCallback(() => {
    clearPendingPostMedia();
    setDesignWaiting(false);
    if (newPostMedia) {
      router.replace('/launches');
    }
  }, [newPostMedia]);
  // The list request failed and SWR has stopped trying: ask again while the
  // calendar is the page on screen.
  useEffect(() => {
    if (!listNotLoaded) {
      return;
    }
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        mutate();
      }
    }, CHANNEL_LIST_RETRY_MS);
    return () => clearInterval(timer);
  }, [listNotLoaded, mutate]);
  if (isLoading || reload || listNotLoaded) {
    return <CalendarSkeleton />;
  }

  return (
    <DNDProvider>
      <Onboarding />
      <CalendarWeekProvider integrations={sortedIntegrations}>
        <div
          className={clsx(
            'flex relative flex-col shrink-0 phone:hidden',
            channelsCollapsed ? 'group sidebar w-[100px]' : 'w-[260px]'
          )}
        >
          <div
            className={clsx(
              'launches-sidebar-panel p-[20px] flex flex-col gap-[15px] transition-all absolute inset-s-0 top-0 w-full h-full overflow-x-hidden overflow-y-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor rounded-[20px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.88),rgba(10,14,26,0.94))] backdrop-blur-xl'
            )}
          >
            <div className="flex items-center">
              <h2 className="group-[.sidebar]:hidden flex-1 text-[20px] font-semibold tracking-[-0.02em]">
                {t('channels')}
              </h2>
              <button
                type="button"
                onClick={() =>
                  setCollapseMenu(collapseMenu === '1' ? '0' : '1')
                }
                aria-label={
                  channelsCollapsed
                    ? t('expand_channels', 'Expand channels')
                    : t('collapse_channels', 'Collapse channels')
                }
                aria-expanded={!channelsCollapsed}
                hidden={narrowScreen}
                className="launches-icon-button group-[.sidebar]:rotate-180 group-[.sidebar]:mx-auto text-btnText bg-white/[0.06] border border-white/10 rounded-[10px] w-[28px] h-[28px] flex items-center justify-center cursor-pointer select-none hover:bg-white/10 transition-colors"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="7"
                  height="13"
                  viewBox="0 0 7 13"
                  fill="none"
                >
                  <path
                    d="M6 11.5L1 6.5L6 1.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
            <div className="flex flex-col gap-[8px] group-[.sidebar]:mx-auto group-[.sidebar]:w-[44px]">
              <AddProviderButton update={() => update(true)} />
              <div className="flex gap-[8px] group-[.sidebar]:flex-col">
                {sortedIntegrations?.length > 0 && <NewPost />}
                {/* Show the AI post generator whenever the tier allows AI —
                    not only when Stripe billing is wired up. Pre-launch (billing
                    off) the tier defaults to PRO, so the feature is available
                    instead of hidden behind an unset STRIPE_PUBLISHABLE_KEY.
                    Once billing is live this is equivalent (paid tiers have ai). */}
                {sortedIntegrations?.length > 0 &&
                  user?.tier?.ai && <GeneratorComponent />}
              </div>
            </div>
            <div className="gap-[32px] flex flex-col select-none flex-1">
              {sortedIntegrations.length === 0 && !channelsCollapsed && (
                <div className="flex-1 max-h-[500px] justify-center items-center flex">
                  <div className="flex flex-col gap-[12px] text-center">
                    <img
                      src="/kanal.webp"
                      alt="No channels"
                      className="mx-auto w-full max-w-[320px] h-auto"
                    />
                    <div className="font-semibold text-[20px]">
                      {t('no_channels', 'No channels yet')}
                    </div>
                    <div className="text-[14px]">
                      {t('connect_your_accounts')}
                    </div>
                  </div>
                </div>
              )}
              {menuIntegrations.map((menu) => (
                <MenuGroupComponent
                  collapsed={channelsCollapsed}
                  changeItemGroup={changeItemGroup}
                  key={menu.name}
                  group={menu}
                  mutate={mutate}
                  continueIntegration={continueIntegration}
                  update={update}
                  refreshChannel={refreshChannel}
                  totalNonDisabledChannels={totalNonDisabledChannels}
                />
              ))}
            </div>
            <div className="mt-[5px] text-center flex flex-col">
              {billingEnabled && user?.isLifetime && (
                <div>{planLabel(user?.tier?.current)} tier</div>
              )}
            </div>
          </div>
        </div>
        <div className="launches-main-panel flex-1 min-w-0 phone:ms-0 ms-[16px] flex-col flex p-[20px] gap-[14px] rounded-[20px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.76),rgba(10,14,26,0.9))] backdrop-blur-xl">
          {/* The channel column is hidden on a phone, and with it went the
              only Add Channel button: a new account opened the calendar on
              a phone and could neither connect a channel nor start a post. */}
          <div
            className="md:hidden flex flex-col gap-[10px]"
            data-testid="phone-calendar-actions"
          >
            {sortedIntegrations.length === 0 && (
              <div className="flex flex-col gap-[4px] text-center">
                <div className="font-semibold text-[18px]">
                  {t('no_channels', 'No channels yet')}
                </div>
                <div className="text-[14px] text-textColor/70">
                  {t('connect_your_accounts')}
                </div>
              </div>
            )}
            <AddProviderButton update={() => update(true)} />
            {sortedIntegrations.length > 0 && (
              <div className="flex">
                <NewPost />
              </div>
            )}
          </div>
          {designWaiting && (
            <div
              role="status"
              data-testid="design-waiting"
              className="flex flex-wrap items-center gap-[10px] rounded-[14px] border border-sky-300/30 bg-sky-400/10 px-[14px] py-[12px] text-[14px]"
            >
              <div className="flex-1 min-w-[200px]">
                <span className="font-semibold">
                  {t(
                    'design_waiting_title',
                    'Your design is saved in Media.'
                  )}
                </span>{' '}
                {t(
                  'design_waiting_text',
                  'Add a channel and a new post opens with it.'
                )}
              </div>
              <button
                type="button"
                onClick={forgetDesign}
                className="rounded-[10px] border border-white/10 px-[12px] py-[6px] text-[13px] hover:bg-white/[0.08]"
              >
                {t('design_waiting_dismiss', 'Not now')}
              </button>
            </div>
          )}
          <Filters />
          <div className="flex-1 flex">
            <Calendar />
          </div>
        </div>
      </CalendarWeekProvider>
    </DNDProvider>
  );
};
