'use client';

import React, {
  FC,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { withThreadFinisher } from '@gitroom/frontend/components/new-launch/finisher/with.thread.finisher';
import { AddEditModalProps } from '@gitroom/frontend/components/new-launch/add.edit.modal';
import clsx from 'clsx';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { PicksSocialsComponent } from '@gitroom/frontend/components/new-launch/picks.socials.component';
import { EditorWrapper } from '@gitroom/frontend/components/new-launch/editor';
import { SelectCurrent } from '@gitroom/frontend/components/new-launch/select.current';
import {
  Providers,
  ShowAllProviders,
} from '@gitroom/frontend/components/new-launch/providers/show.all.providers';
import { providerSupportsComments } from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import { valuesForChannel } from '@gitroom/frontend/components/new-launch/comments-per-channel';
import { waitsForCommentStep } from '@gitroom/frontend/components/new-launch/comment-step';
import { useExistingData } from '@gitroom/frontend/components/launches/helpers/use.existing.data';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { DatePicker } from '@gitroom/frontend/components/launches/helpers/date.picker';
import { TrialDateWarning } from '@gitroom/frontend/components/billing/trial.bar';
import { useShallow } from 'zustand/react/shallow';
import { RepeatComponent } from '@gitroom/frontend/components/launches/repeat.component';
import { TagsComponent } from '@gitroom/frontend/components/launches/tags.component';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { readResponseError } from '@gitroom/helpers/utils/response.error';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import {
  areYouSure,
  useModals,
} from '@gitroom/frontend/components/layout/new-modal';
import { composerWork } from '@gitroom/frontend/components/new-launch/unsaved-work';
import {
  dateTimeFormat,
  isUSCitizen,
} from '@gitroom/frontend/components/launches/helpers/isuscitizen.utils';
import { capitalize } from 'lodash';
import { SelectCustomer } from '@gitroom/frontend/components/launches/select.customer';
import { DummyCodeComponent } from '@gitroom/frontend/components/new-launch/dummy.code.component';
import { ComposerChat } from '@gitroom/frontend/components/new-launch/composer-chat';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { CreationMethodBadge } from '@gitroom/frontend/components/launches/creation.method.badge';
import { ReviewSign } from '@gitroom/frontend/components/launches/review.sign';
import {
  SettingsIcon,
  ChevronDownIcon,
  CloseIcon,
  TrashIcon,
  DropdownArrowSmallIcon,
} from '@gitroom/frontend/components/ui/icons';
import { useHasScroll } from '@gitroom/frontend/components/ui/is.scroll.hook';
import { useShortlinkPreference } from '@gitroom/frontend/components/settings/shortlink-preference.component';
import dayjs from 'dayjs';
import { useFireEvents } from '@gitroom/helpers/utils/use.fire.events';
import { Button } from '@gitroom/frontend/components/ui/button';
import {
  deleteFromAllChannelsNote,
  deletePostQuestion,
} from '@gitroom/frontend/components/launches/helpers/delete.texts';

export const ManageModal: FC<AddEditModalProps> = (props) => {
  const t = useT();
  const fetch = useFetch();
  const ref = useRef(null);
  const existingData = useExistingData();
  const [loading, setLoading] = useState(false);
  // "Post now" opened by its arrow: on a touch screen there is no hover, and
  // a tap on the main button schedules at once.
  const [postNowOpen, setPostNowOpen] = useState(false);
  // The assistant's panel sits right above this button. While it is open,
  // "Post now" must not unfold under a passing cursor: it would cover the
  // message field and a click meant for the chat would publish the post.
  const [assistantOpen, setAssistantOpen] = useState(false);
  const assistantOpenChange = useCallback((open: boolean) => {
    setAssistantOpen(open);
    if (open) {
      setPostNowOpen(false);
    }
  }, []);
  const toaster = useToaster();
  const fireEvents = useFireEvents();
  const modal = useModals();
  const [showSettings, setShowSettings] = useState(false);
  // Phones have no room for the preview column beside the editor; the
  // preview takes the editor's place instead (upstream 48aa7e2c).
  const [phoneTab, setPhoneTab] = useState<'edit' | 'preview'>('edit');
  const [settingsPulse, setSettingsPulse] = useState(false);
  const [pointOutChannels, setPointOutChannels] = useState(false);
  const channelsRef = useRef<HTMLDivElement>(null);
  const { data: shortlinkPreferenceData } = useShortlinkPreference();

  const { addEditSets, mutate, customClose, onClose, dummy } = props;
  const closeEditor = useCallback(
    () => (onClose || modal.closeAll)(),
    [onClose, modal.closeAll]
  );
  const { disableComposerChat } = useVariables();

  const {
    selectedIntegrations,
    hide,
    date,
    setDate,
    repeater,
    setRepeater,
    tags,
    setTags,
    integrations,
    setSelectedIntegrations,
    locked,
    current,
    activateExitButton,
    setHide,
    channelDates,
    setChannelDate,
  } = useLaunchStore(
    useShallow((state) => ({
      hide: state.hide,
      setHide: state.setHide,
      date: state.date,
      setDate: state.setDate,
      channelDates: state.channelDates,
      setChannelDate: state.setChannelDate,
      current: state.current,
      repeater: state.repeater,
      setRepeater: state.setRepeater,
      tags: state.tags,
      setTags: state.setTags,
      selectedIntegrations: state.selectedIntegrations,
      integrations: state.integrations,
      setSelectedIntegrations: state.setSelectedIntegrations,
      locked: state.locked,
      activateExitButton: state.activateExitButton,
    }))
  );

  // A post with words or a file in it and no channel yet: the next step is
  // the channels, so the line beside them stands out.
  const hasContent = useLaunchStore((state) =>
    (state.global ?? []).some((p) =>
        /(^|>)\s*[^\s<>]/.test(p.content ?? '') || !!p.media?.length)
  );

  // "Select a channel first" was a dead button. It takes the person to the
  // channels now, and focuses the first one.
  const showChannels = useCallback(() => {
    setPhoneTab('edit');
    setPointOutChannels(true);
    requestAnimationFrame(() => {
      channelsRef.current?.scrollIntoView({ block: 'nearest' });
      channelsRef.current
        ?.querySelector<HTMLElement>('[data-channel-pick]')
        ?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (!pointOutChannels) {
      return;
    }
    const timer = setTimeout(() => setPointOutChannels(false), 1600);
    return () => clearTimeout(timer);
  }, [pointOutChannels]);

  const prevIntegrationCount = useRef(selectedIntegrations.length);

  // Group schedules: the channels the post was saved with, each its own post
  // with its own date. The channel in view, or the one that was opened.
  const existingPosts = useMemo(
    () => [existingData, ...(existingData.siblings || [])],
    [existingData]
  );
  const channel =
    existingPosts.find((p) => p.integration === current) || existingData;
  const channelDate = channelDates[current];
  const pickerDate = channelDate || date;
  const setPickerDate = useCallback(
    (newDate: dayjs.Dayjs) => {
      if (channelDate) {
        return setChannelDate(current, newDate);
      }
      setDate(newDate);
    },
    [channelDate, current]
  );
  const channelName = (id: string) =>
    integrations.find((i) => i.id === id)?.name || '';
  const dateOf = (id: string) => channelDates[id] || date;

  useEffect(() => {
    if (hide) {
      setHide(false);
    }
  }, [hide]);

  useEffect(() => {
    if (selectedIntegrations.length > prevIntegrationCount.current) {
      setSettingsPulse(true);
      const timer = setTimeout(() => setSettingsPulse(false), 1500);
      prevIntegrationCount.current = selectedIntegrations.length;
      return () => clearTimeout(timer);
    }
    prevIntegrationCount.current = selectedIntegrations.length;
  }, [selectedIntegrations.length]);

  const currentIntegrationText = useMemo(() => {
    if (current === 'global') {
      return (
        <div className="flex items-center gap-[10px]">
          <div className="relative">
            <SettingsIcon size={15} className="text-white" />
          </div>
          <div>Settings</div>
        </div>
      );
    }

    const currentIntegration = integrations.find((p) => p.id === current)!;

    return (
      <div className="flex items-center gap-[10px]">
        <div className="relative">
          <img
            src={`/icons/platforms/${currentIntegration.identifier}.png`}
            className="w-[20px] h-[20px] rounded-[4px]"
            alt={currentIntegration.identifier}
          />
          <SettingsIcon
            size={15}
            className="text-white absolute inset-e-[-5px] bottom-[-5px]"
          />
        </div>
        <div>
          {currentIntegration.name} {t('channel_settings', 'Settings')}
        </div>
      </div>
    );
  }, [current]);

  const changeCustomer = useCallback(
    (customer: string) => {
      const neededIntegrations = integrations.filter(
        (p) => p?.customer?.id === customer
      );
      setSelectedIntegrations(
        neededIntegrations.map((p) => ({
          settings: {},
          selectedIntegrations: p,
        }))
      );
    },
    [integrations]
  );

  // What the composer opened with: the store is filled before this renders
  // (AddEditModalInnerInner waits for the values). Closing or leaving asks
  // only when something differs from it.
  const openedWith = useRef<string | undefined>(undefined);
  if (openedWith.current === undefined) {
    openedWith.current = composerWork(useLaunchStore.getState());
  }
  const saved = useRef(false);
  const hasUnsavedWork = useCallback(() => {
    if (saved.current) {
      return false;
    }
    const state = useLaunchStore.getState();
    return (
      composerWork(state) !== openedWith.current ||
      // Each channel's settings form knows what it opened with.
      state.selectedIntegrations.some((p) =>
        p.ref?.current?.settingsChanged?.()
      )
    );
  }, []);

  useEffect(() => {
    if (dummy) {
      return;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedWork()) {
        return;
      }
      event.preventDefault();
      // Browsers that predate preventDefault() here want a returnValue.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dummy, hasUnsavedWork]);

  const askClose = useCallback(async () => {
    if (!activateExitButton || dummy) {
      return;
    }

    if (!hasUnsavedWork()) {
      if (customClose) {
        customClose();
        return;
      }
      closeEditor();
      return;
    }

    if (
      await deleteDialog(
        t(
          'are_you_sure_you_want_to_close_this_modal_all_data_will_be_lost',
          'Are you sure you want to close this window? Unsaved changes will be lost.'
        ),
        t('yes_close_it', 'Yes, close it!')
      )
    ) {
      if (customClose) {
        customClose();
        return;
      }
      closeEditor();
    }
  }, [activateExitButton, dummy, hasUnsavedWork, customClose, closeEditor]);

  const deletePost = useCallback(async () => {
    setLoading(true);
    try {
      let groups: string[] = [existingData.group!];
      if (existingData.siblings?.length) {
        // Saved for several channels: all of them, or only the one in view.
        groups = await new Promise<string[]>((resolve) => {
          modal.openModal({
            id: 'delete-post-channels',
            title: t('delete_post', 'Delete Post'),
            onClose: () => resolve([]),
            children: (
              <div className="flex flex-col">
                <div className="text-[20px] mb-[20px]">
                  {t(
                    'delete_post_from_all_channels_question',
                    'This post was created for more than one channel. Do you want to delete it from all of them?'
                  )}{' '}
                  {deleteFromAllChannelsNote(t)}
                </div>
                <div className="flex w-full gap-[10px]">
                  <div className="flex-1 flex">
                    <Button
                      type="button"
                      className="flex-1"
                      onClick={() => {
                        modal.closeById('delete-post-channels');
                        resolve(existingPosts.map((p) => p.group!));
                      }}
                    >
                      {t('delete_from_all_channels', 'Delete from all channels')}
                    </Button>
                  </div>
                  <div className="flex-1 flex">
                    <Button
                      type="button"
                      secondary
                      className="flex-1"
                      onClick={() => {
                        modal.closeById('delete-post-channels');
                        resolve([channel.group!]);
                      }}
                    >
                      {t('delete_only_from', 'Only from')}{' '}
                      {channelName(channel.integration)}
                    </Button>
                  </div>
                </div>
              </div>
            ),
          });
        });
        if (!groups.length) {
          return;
        }
      } else if (
        !(await deleteDialog(
          deletePostQuestion(t, {
            state: existingData.posts?.[0]?.state,
            identifier: integrations.find(
              (i) => i.id === existingData.integration
            )?.identifier,
          }),
          t('yes_delete_it', 'Yes, delete it!')
        ))
      ) {
        return;
      }
      for (const group of groups) {
        const response = await fetch(`/posts/${group}`, {
          method: 'DELETE',
        });
        if (!response.ok) {
          toaster.show(
            `${t(
              'post_delete_failed',
              'Could not delete the post'
            )}: ${await readResponseError(response)}`,
            'warning'
          );
          // The channels deleted before the failure leave the calendar.
          mutate();
          return;
        }
      }
      mutate();
      closeEditor();
    } catch (e) {
      console.error('[Postra:posts] delete failed', e);
      toaster.show(
        t('post_delete_failed', 'Could not delete the post'),
        'warning'
      );
    } finally {
      setLoading(false);
    }
  }, [existingData, existingPosts, channel, mutate, modal, integrations]);

  const schedule = useCallback(
    (type: 'draft' | 'now' | 'schedule' | 'update') => async () => {
      let republish = false;
      // Group schedules: the channels saved as another type than `type`.
      const saveAs: Record<string, 'draft' | 'schedule' | 'update'> = {};
      const saveTypeOf = (id: string) => saveAs[id] || type;
      const existing = existingPosts.filter((p) => p.integration);
      // The channels that already went out, or are going out right now —
      // judged by the date the post is saved with. Judged by the date just
      // picked, a scheduled post moved into the past was taken for published:
      // "This post was already published", and "Just update the post
      // details" left it queued behind its time, where nothing picks it up.
      const published = existing.filter(
        (p) =>
          p.posts?.[0]?.state === 'PUBLISHED' ||
          (p.posts?.[0]?.state === 'QUEUE' &&
            !!p.posts?.[0]?.publishDate &&
            dayjs().isAfter(dayjs(p.posts[0].publishDate)))
      );
      const others = existing.filter((p) => p !== channel);

      // A date that has passed makes "Add to calendar" publish at once (the
      // workflow does not wait for a time behind it), while the customer
      // thinks the post is scheduled. Published channels have
      // their own question below.
      if (
        type === 'schedule' &&
        !dummy &&
        !addEditSets &&
        !published.includes(channel) &&
        dayjs().isAfter(pickerDate)
      ) {
        const postNow = await areYouSure({
          title: t('publish_date_passed_title', 'This date has passed'),
          description: t(
            'publish_date_passed',
            'The publish date {{date}} is in the past, so the post would go out right away. Post it now, or pick a new date?',
            {
              date: pickerDate.format(
                dateTimeFormat()
              ),
            }
          ),
          approveLabel: t('post_now', 'Post now'),
          cancelLabel: t('change_the_date', 'Change the date'),
        });
        if (!postNow) {
          return;
        }
        type = 'now';
      }

      // Another channel whose date already passed would go out right away; it
      // only gets its details saved.
      if (type === 'schedule') {
        for (const p of others) {
          if (
            !published.includes(p) &&
            dayjs().isAfter(dateOf(p.integration).utc())
          ) {
            saveAs[p.integration] = 'update';
          }
        }
      }

      // A draft of a post with other channels leaves the published ones as
      // they are.
      if (type === 'draft' && existingData.siblings?.length) {
        for (const p of published) {
          if (p.posts[0].state === 'PUBLISHED') {
            saveAs[p.integration] = 'update';
          }
        }
      }

      // The save that leaves a channel in its state.
      const asItIs = (p: (typeof existing)[number]) =>
        p.posts?.[0]?.state === 'DRAFT'
          ? 'draft'
          : p.posts?.[0]?.state === 'QUEUE' && !published.includes(p)
          ? 'schedule'
          : 'update';

      // Like the delete: a save that would change the state of the other
      // channels (scheduling their drafts, moving them to drafts) asks
      // whether to do it for all of them or only the channel in view.
      if (
        type !== 'update' &&
        others.some(
          (p) =>
            !saveAs[p.integration] &&
            // the republish question covers the published ones
            (type === 'draft' || !published.includes(p)) &&
            asItIs(p) !== type
        )
      ) {
        const question =
          type === 'draft'
            ? t(
                'draft_post_in_all_channels_question',
                'This post was created for more than one channel. Do you want to move all of them to drafts?'
              )
            : type === 'now'
            ? t(
                'post_now_in_all_channels_question',
                'This post was created for more than one channel. Do you want to post all of them now?'
              )
            : t(
                'schedule_post_in_all_channels_question',
                'This post was created for more than one channel. Do you want to schedule all of them?'
              );
        const allChannels =
          type === 'draft'
            ? t('draft_all_channels', 'Move all channels to drafts')
            : type === 'now'
            ? t('post_now_all_channels', 'Post all channels now')
            : t('schedule_all_channels', 'Schedule all channels');

        const whichChannels = await new Promise((resolve) => {
          modal.openModal({
            id: 'change-post-channels',
            title: t('what_do_you_want_to_do', 'What do you want to do?'),
            onClose: () => resolve(undefined),
            children: (
              <div className="flex flex-col">
                <div className="text-[20px] mb-[20px]">{question}</div>
                <div className="flex w-full gap-[10px]">
                  <div className="flex-1 flex">
                    <Button
                      type="button"
                      className="flex-1"
                      onClick={() => {
                        modal.closeById('change-post-channels');
                        resolve('all');
                      }}
                    >
                      {allChannels}
                    </Button>
                  </div>
                  {/* a published channel in view stays published on a draft */}
                  {!saveAs[channel.integration] && (
                    <div className="flex-1 flex">
                      <Button
                        type="button"
                        secondary
                        className="flex-1"
                        onClick={() => {
                          modal.closeById('change-post-channels');
                          resolve('only');
                        }}
                      >
                        {t('only_channel', 'Only')}{' '}
                        {channelName(channel.integration)}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ),
          });
        });

        if (!whichChannels) {
          return;
        }

        if (whichChannels === 'only') {
          for (const p of others) {
            saveAs[p.integration] = asItIs(p);
          }
        }
      }

      // The published channels that would go out again.
      const republishing = published.filter((p) => !saveAs[p.integration]);

      if ((type === 'now' || type === 'schedule') && republishing.length) {
        const channels = republishing
          .map((p) =>
            type === 'now'
              ? channelName(p.integration)
              : `${channelName(p.integration)} at ${dateOf(p.integration)
                  .local()
                  .format(dateTimeFormat())}`
          )
          .join(', ');
        const recurring =
          !!repeater || !!existingData?.posts?.[0]?.intervalInDays;
        // It closes on a choice, so a save that then fails its checks shows
        // the channel to fix (upstream 003a77eb).
        const whatToDo = await new Promise((resolve) => {
          modal.openModal({
            id: 'republish-post',
            title: t('what_do_you_want_to_do', 'What do you want to do?'),
            onClose: () => resolve(undefined),
            children: (
              <div className="flex flex-col">
                <div className="text-[20px] mb-[20px]">
                  {type === 'now'
                    ? t(
                        'republish_sends_again_now',
                        'This post was already published. Publishing it again sends it to {{channels}} right now.',
                        { channels: channels || t('its_channel', 'its channel') }
                      )
                    : t(
                        'republish_sends_again',
                        'This post was already published. Publishing it again sends it to {{channels}}.',
                        { channels: channels || t('its_channel', 'its channel') }
                      )}
                  {recurring && (
                    <div className="mt-[10px] text-[16px]">
                      {t(
                        'republish_repeats',
                        'It repeats: your changes apply to every repeat from now on.'
                      )}
                    </div>
                  )}
                </div>
                <div className="flex w-full gap-[10px]">
                  <div className="flex-1 flex">
                    <Button
                      type="button"
                      className="flex-1"
                      onClick={() => {
                        modal.closeById('republish-post');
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
                        modal.closeById('republish-post');
                        resolve('republish');
                      }}
                    >
                      {t('republish_the_post', 'Republish the post')}
                    </Button>
                  </div>
                </div>
              </div>
            ),
          });
        });

        if (!whatToDo) {
          return;
        }
        if (whatToDo === 'update') {
          for (const p of republishing) {
            saveAs[p.integration] = 'update';
          }
          // A post saved on its own (no other channels) keeps its single
          // update request, as before.
          if (!existingData.siblings?.length) {
            type = 'update';
          }
        }
        // The server refuses to requeue a published post without it.
        if (whatToDo === 'republish') {
          republish = true;
        }
      }

      setLoading(true);

      try {
        // Pull the local values to build the payload, but rely on the server
        // (`/posts/valid`) for the actual validation — checkValidity now lives
        // server-side so it can't be bypassed.
        const allValues = await ref.current.getAllValues();

        const integrationById = (id: string) =>
          selectedIntegrations.find((p) => p.integration.id === id);
        const takesComments = (id: string) => {
          const integration = integrationById(id)?.integration;
          const provider = Providers.find(
            (p) => p.identifier === integration?.identifier
          );
          return (
            (!provider || providerSupportsComments(provider.component)) &&
            !waitsForCommentStep(integration)
          );
        };

        const group = existingData.group || makeId(10);

        const posts = allValues.map((post: any) => {
          const comments = takesComments(post.id);
          const { settings, values } = withThreadFinisher(
            post.settings,
            valuesForChannel(post.values, comments),
            comments
          );
          return {
            integration: {
              id: post.id,
            },
            // every channel of an existing post updates its own post
            group:
              existingPosts.find((p) => p.integration === post.id)?.group ||
              group,
            ...(channelDates[post.id]
              ? {
                  date: channelDates[post.id]
                    .utc()
                    .format('YYYY-MM-DDTHH:mm:ss'),
                }
              : {}),
            settings,
            value: values.map((value: any) => ({
              ...(value.id ? { id: value.id } : {}),
              content: value.content,
              delay: value.delay || 0,
              image:
                (value?.media || []).map(
                  ({ id, path, alt, thumbnail, thumbnailTimestamp }: any) => ({
                    id,
                    path,
                    alt,
                    thumbnail,
                    thumbnailTimestamp,
                  })
                ) || [],
            })),
          };
        });

        if (!dummy) {
          const validResponse = await fetch('/posts/valid', {
            method: 'POST',
            body: JSON.stringify({ type, posts }),
          });
          if (!validResponse.ok) {
            console.error(
              '[Postra:posts] /posts/valid failed',
              validResponse.status
            );
            toaster.show(
              `${t(
                'post_validation_failed',
                'Could not validate the post'
              )}: ${await readResponseError(validResponse)}`,
              'warning'
            );
            return;
          }
          const checkAllValid = await validResponse.json();

          const focus = (id: string, where: 'fix' | 'preview') => {
            integrationById(id)?.ref?.current?.[where]?.();
          };

          const notEnoughChars = checkAllValid.filter(
            (p: any) => p.emptyContent
          );

          for (const item of notEnoughChars) {
            toaster.show(
              `${capitalize(item.identifier.split('-')[0])} (${item.name}):` +
                ' ' +
                t(
                  'post_needs_content_or_image',
                  'Your post should have at least one character or one image.'
                ),
              'warning',
              item.code
            );
            setLoading(false);
            focus(item.id, 'preview');
            return;
          }

          // A channel saved as a draft gets these checks once it's scheduled.
          for (const item of checkAllValid.filter(
            (p: any) => saveTypeOf(p.id) !== 'draft'
          )) {
            if (item.valid === false) {
              toaster.show(
                `${capitalize(item.identifier.split('-')[0])} (${
                  item.name
                }): ${
                  item.settingsError ||
                  t('please_fix_your_settings', 'Please fix your settings')
                }`,
                'warning',
                item.code
              );
              focus(item.id, 'fix');
              setLoading(false);
              setShowSettings(true);
              return;
            }

            if (item.errors !== true) {
              toaster.show(
                `${capitalize(item.identifier.split('-')[0])} (${
                  item.name
                }): ${item.errors}`,
                'warning',
                item.code
              );
              focus(item.id, 'preview');
              setLoading(false);
              setShowSettings(false);
              return;
            }

            if (item.tooLong) {
              toaster.show(
                `${item.name} (${item.identifier}) ${t(
                  'post_is_too_long',
                  'post is too long, please fix it'
                )}`,
                'warning',
                item.code
              );
              focus(item.id, 'preview');
              setLoading(false);
              return;
            }
          }
        }

        const shortlinkPreference = shortlinkPreferenceData?.shortlink || 'ASK';

        let shortLink = false;

        if (!dummy && shortlinkPreference !== 'NO') {
          const shortlinkResponse = await fetch('/posts/should-shortlink', {
            method: 'POST',
            body: JSON.stringify({
              messages: allValues
                // platforms that remove links won't keep shortlinks either
                .filter(
                  (p: any) => !integrationById(p.id)?.integration?.stripLinks
                )
                .flatMap((p: any) => p.values.flatMap((a: any) => a.content)),
            }),
          });
          if (!shortlinkResponse.ok) {
            // shortlinking is optional — a failure here must not block publishing
            console.error(
              '[Postra:posts] /posts/should-shortlink failed',
              shortlinkResponse.status
            );
          }
          const shortLinkUrl = shortlinkResponse.ok
            ? await shortlinkResponse.json()
            : { ask: false };

          if (shortLinkUrl.ask) {
            if (shortlinkPreference === 'YES') {
              // Automatically shortlink without asking
              shortLink = true;
            } else {
              // ASK: Show the dialog
              shortLink = await deleteDialog(
                t(
                  'shortlink_urls_question',
                  'Do you want to shortlink the URLs? it will let you get statistics over clicks'
                ),
                t('yes_shortlink_it', 'Yes, shortlink it!')
              );
            }
          }
        }

        // When the version in this editor was last saved: the server refuses
        // a save over a newer one (409) instead of replacing a colleague's
        // work. Every channel of the post counts, siblings included.
        const loadedAt = existingPosts
          .flatMap((p) => p.posts || [])
          .map((p: any) => p?.updatedAt)
          .filter(Boolean)
          .sort()
          .pop();

        const data: Record<string, any> = {
          type,
          ...(loadedAt ? { expectedUpdatedAt: loadedAt } : {}),
          ...(republish ? { republish } : {}),
          ...(repeater ? { inter: repeater } : {}),
          tags,
          shortLink,
          date: date.utc().format('YYYY-MM-DDTHH:mm:ss'),
          posts,
        };

        if (dummy) {
          modal.openModal({
            title: '',
            children: <DummyCodeComponent code={data} />,
            classNames: {
              modal: 'w-full bg-transparent text-textColor',
            },
            size: '100%',
            withCloseButton: false,
            closeOnEscape: true,
            closeOnClickOutside: true,
          });

          setLoading(false);
        }

        if (!dummy) {
          if (addEditSets) {
            addEditSets(data);
          } else {
            // One request for every channel, each with the type it is saved
            // as, so a refusal on one channel leaves the others unsaved too.
            // The other channels keep their own tags unless the tags were
            // changed here (they all got the open channel's).
            const tagsOf = (p: any) =>
              (p?.posts?.[0]?.tags || []).map((t: any) => ({
                label: t.tag.name,
                value: t.tag.name,
              }));
            const names = (list: { value: string }[]) =>
              JSON.stringify(list.map((t) => t.value).sort());
            const tagsKept = names(tags) === names(tagsOf(existingData));
            const request: Record<string, any> = {
              ...data,
              posts: posts.map((p: any) => {
                const loaded = existingPosts.find(
                  (e) => e.integration === p.integration.id
                );
                // Each channel against the version it was read at.
                const readAt = (loaded?.posts || [])
                  .map((post: any) => post?.updatedAt)
                  .filter(Boolean)
                  .sort()
                  .pop();
                return {
                  ...p,
                  type: saveTypeOf(p.integration.id),
                  ...(readAt && data.expectedUpdatedAt
                    ? { expectedUpdatedAt: readAt }
                    : {}),
                  // The server post payload isn't typed with tags.
                  ...(tagsKept && (loaded?.posts?.[0] as any)?.tags
                    ? { tags: tagsOf(loaded) }
                    : {}),
                };
              }),
            };
            let saveResponse = await fetch('/posts', {
              method: 'POST',
              body: JSON.stringify(request),
            });
            if (saveResponse.status === 409) {
              const overwrite = await deleteDialog(
                t(
                  'post_changed_meanwhile',
                  'Someone else saved changes to this post after you opened it. Replace their version with yours, or keep theirs and close the editor?'
                ),
                t('overwrite_with_mine', 'Replace with mine'),
                t('post_changed_title', 'This post was changed'),
                t('keep_their_version', 'Keep theirs')
              );
              if (!overwrite) {
                mutate();
                closeEditor();
                return;
              }
              delete request.expectedUpdatedAt;
              for (const post of request.posts) {
                delete post.expectedUpdatedAt;
              }
              saveResponse = await fetch('/posts', {
                method: 'POST',
                body: JSON.stringify(request),
              });
            }
            if (!saveResponse.ok) {
              const reason = await readResponseError(saveResponse);
              console.error('[Postra:posts] save failed', saveResponse.status);
              toaster.show(
                `${t('post_save_failed', 'Could not save the post')}: ${reason}`,
                'warning'
              );
              return;
            }
            mutate();
            fireEvents('post_saved', {
              type,
              edit: !!existingData.integration,
            });
            toaster.show(
              type === 'draft'
                ? t(
                    'draft_saved_not_scheduled',
                    'Saved as a draft. It will not be published until you schedule it.'
                  )
                : !existingData.integration
                ? t('added_successfully', 'Added successfully')
                : t('updated_successfully', 'Updated successfully')
            );
          }
          // Saved: closing or leaving loses nothing any more.
          saved.current = true;
          if (customClose) {
            setTimeout(() => {
              customClose();
            }, 2000);
          }

          if (!addEditSets) {
            closeEditor();
          }
        }
      } catch (e) {
        console.error('[Postra:posts] schedule failed', e);
        toaster.show(
          t(
            'post_save_unexpected_error',
            'Something went wrong while saving. Your content is still here - please try again.'
          ),
          'warning'
        );
      } finally {
        setLoading(false);
      }
    },
    [
      ref,
      repeater,
      tags,
      date,
      channelDates,
      current,
      channel,
      existingPosts,
      integrations,
      addEditSets,
      dummy,
      shortlinkPreferenceData,
      selectedIntegrations,
      existingData,
      fireEvents,
    ]
  );

  return (
    <div className="w-full h-full flex-1 p-[40px] mobile:p-[16px] phone:p-0 flex relative">
      {/* A solid, framed panel: on the blurred page a see-through one
          had no visible edge. */}
      <div className="flex flex-1 bg-newBgColorInner border border-white/15 shadow-[0_24px_80px_rgba(0,0,0,0.55)] rounded-[20px] flex-col phone:border-0 phone:rounded-none">
        <div
          className={clsx(
            'flex-1 flex',
            phoneTab === 'preview' && 'phone:flex-col'
          )}
        >
          <div
            className={clsx(
              'flex flex-col flex-1 border-e border-newBorder phone:border-e-0',
              phoneTab === 'preview' && 'phone:flex-none'
            )}
          >
            <div className="bg-newBgColor h-[65px] rounded-s-[20px] rounded-b-none! flex items-center phone:justify-center gap-[12px] px-[20px] text-[20px] font-semibold relative">
              {t('create_post_title', 'Create Post')}
              <CreationMethodBadge
                creationMethod={existingData?.posts?.[0]?.creationMethod}
                size="sm"
              />
              <button
                type="button"
                onClick={() =>
                  setPhoneTab(phoneTab === 'preview' ? 'edit' : 'preview')
                }
                aria-pressed={phoneTab === 'preview'}
                className={clsx(
                  'hidden phone:flex absolute inset-s-[16px] top-1/2 -translate-y-1/2 items-center gap-[6px] text-[13px] font-semibold rounded-[8px] px-[10px] h-[32px] border',
                  phoneTab === 'preview'
                    ? 'border-sky-400/60 text-sky-300 bg-white/[0.06]'
                    : 'border-white/10 text-[#A3A3A3]'
                )}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2" />
                </svg>
                {phoneTab === 'preview'
                  ? t('edit_post_tab', 'Edit')
                  : t('preview', 'Preview')}
              </button>
              <button
                type="button"
                aria-label={t('close', 'Close')}
                onClick={askClose}
                className="hidden phone:flex absolute inset-e-[16px] top-1/2 -translate-y-1/2 cursor-pointer text-[#A3A3A3] hover:text-white"
              >
                <CloseIcon />
              </button>
            </div>
            <div
              className={clsx(
                'flex-1 flex flex-col gap-[16px]',
                phoneTab === 'preview' && 'phone:hidden'
              )}
            >
              <div
                className={clsx('flex-1 relative', showSettings && 'hidden')}
              >
                <div
                  id="social-content"
                  className="gap-[32px] flex flex-col pe-[8px] pt-[20px] ps-[20px] absolute top-0 left-0 w-full h-full overflow-x-hidden overflow-y-scroll scrollbar scrollbar-thumb-newColColor scrollbar-track-newBgColorInner"
                >
                  {!!existingData.integration && (
                    <ReviewSign
                      note
                      postId={channel?.posts?.[0]?.id}
                      className="text-[13px]"
                    />
                  )}
                  <div className="flex w-full">
                    <div
                      ref={channelsRef}
                      className="flex flex-1 flex-col gap-[12px]"
                    >
                      <PicksSocialsComponent
                        toolTip={true}
                        pointOut={pointOutChannels}
                      />
                      {/* Nothing is selected on a new post: say what the
                          greyed-out avatars are for. On its own line: beside
                          them it gave its width back after the first pick,
                          and the next click landed on another channel. */}
                      {selectedIntegrations.length === 0 &&
                        !existingData.integration && (
                          <div
                            className={clsx(
                              'text-[13px]',
                              hasContent
                                ? 'font-semibold text-textColor'
                                : 'text-textColor/60'
                            )}
                          >
                            {t(
                              'composer_pick_channel_hint',
                              'Click a channel to choose where this post goes'
                            )}
                          </div>
                        )}
                    </div>
                    <div>
                      {/* an existing post keeps its channels */}
                      {!dummy && !existingData.integration && (
                        <SelectCustomer
                          onChange={changeCustomer}
                          integrations={integrations}
                        />
                      )}
                    </div>
                  </div>
                  <div className="flex flex-1 gap-[6px] flex-col">
                    <div>
                      {(!existingData.integration ||
                        !!existingData.siblings?.length) && <SelectCurrent />}
                    </div>
                    <div className="flex-1 flex">
                      {!hide && <EditorWrapper totalPosts={1} value="" />}
                    </div>
                    <div
                      id="social-empty"
                      className={clsx(
                        'pb-[16px]'
                        // current !== 'global' && 'hidden'
                      )}
                    />
                  </div>
                </div>
              </div>
              <div
                id="wrapper-settings"
                className={clsx(
                  'pb-[20px] px-[20px] select-none',
                  showSettings && 'flex-1 flex pt-[20px]',
                  current === 'global' && 'hidden'
                )}
              >
                <div className="flex-1 flex flex-col rounded-[12px] gap-[12px] overflow-hidden bg-newSettings">
                  <div
                    onClick={() => setShowSettings(!showSettings)}
                    className={clsx(
                      'bg-[#38bdf8] rounded-[12px] flex items-center gap-[8px] cursor-pointer p-[12px] transition-shadow',
                      showSettings ? 'rounded-b-none!' : '',
                      settingsPulse && 'animate-settings-pulse'
                    )}
                    onAnimationEnd={() => setSettingsPulse(false)}
                  >
                    <div className="flex-1 text-[14px] font-semibold text-white">
                      {currentIntegrationText}
                    </div>
                    <div>
                      <ChevronDownIcon
                        rotated={showSettings}
                        className="text-white"
                      />
                    </div>
                  </div>
                  <div
                    className={clsx(
                      !showSettings ? 'hidden' : 'flex-1',
                      'text-[14px] text-textColor font-medium relative'
                    )}
                  >
                    <div className="absolute left-0 top-0 w-full h-full flex flex-col overflow-x-hidden overflow-y-auto scrollbar scrollbar-thumb-newBgColorInner scrollbar-track-newColColor">
                      <div
                        id="social-settings"
                        className="flex flex-col gap-[20px] bg-newBgColor"
                      />
                    </div>
                  </div>
                  <style>
                    {`#social-settings [data-id="${current}"] {display: block !important;}
@keyframes settings-pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0); }
  25% { box-shadow: 0 0 16px 4px rgba(56, 189, 248, 0.7); }
  50% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0); }
  75% { box-shadow: 0 0 16px 4px rgba(56, 189, 248, 0.7); }
}
.animate-settings-pulse { animation: settings-pulse 1.5s ease-in-out; }`}
                  </style>
                </div>
              </div>
            </div>
          </div>
          <div
            className={clsx(
              // A fixed 580px left the editor about 110px on a tablet in
              // portrait; up to 1025px the preview takes 40% instead.
              'w-[580px] mobile:w-[40%] flex flex-col',
              phoneTab === 'preview' ? 'phone:w-full phone:flex-1' : 'phone:hidden'
            )}
          >
            <div className="bg-newBgColor h-[65px] rounded-e-[20px] rounded-b-none! flex phone:hidden items-center px-[20px] text-[20px] font-semibold">
              <div className="flex-1">{t('post_preview', 'Post Preview')}</div>
              {/* A real button: the bare icon had no name and no keyboard
                  access, and Escape is off in this modal. */}
              <button
                type="button"
                aria-label={t('close', 'Close')}
                onClick={askClose}
                className="cursor-pointer"
              >
                <CloseIcon className="text-[#A3A3A3]" />
              </button>
            </div>
            <div className="flex-1 relative">
              <Scrollable
                scrollClasses="pe-[20px]!"
                className="absolute top-0 p-[20px] pe-[8px] left-0 w-full h-full overflow-x-hidden overflow-y-scroll scrollbar scrollbar-thumb-newColColor scrollbar-track-newBgColorInner"
              >
                <ShowAllProviders ref={ref} />
              </Scrollable>
            </div>
          </div>
        </div>
        <div className="select-none h-[84px] mobile:h-auto mobile:flex-col mobile:items-stretch mobile:gap-[12px] mobile:py-[12px] py-[20px] border-t border-newBorder flex items-center">
          <div className="flex-1 flex mobile:flex-wrap mobile:justify-center ps-[20px] mobile:px-[16px] phone:px-0 gap-[8px]">
            {!dummy && (
              <TagsComponent
                name="tags"
                label={t('tags', 'Tags')}
                initial={tags}
                onChange={(e) => {
                  setTags(e.target.value);
                }}
              />
            )}

            {!dummy && (
              <RepeatComponent repeat={repeater} onChange={setRepeater} />
            )}
          </div>
          <div className="pe-[20px] mobile:ps-[16px] mobile:pe-[76px] phone:px-0 flex items-center justify-end mobile:justify-center mobile:flex-wrap gap-[8px]">
            {existingData?.integration && !existingData.unsaved && (
              <button
                onClick={deletePost}
                className="cursor-pointer flex text-[#FF3F3F] gap-[8px] items-center text-[15px] font-semibold"
              >
                <div>
                  <TrashIcon />
                </div>
                <div>{t('delete_post', 'Delete Post')}</div>
              </button>
            )}
            <TrialDateWarning date={pickerDate} />
            <DatePicker onChange={setPickerDate} date={pickerDate} />
            {!addEditSets && (
              <button
                disabled={
                  selectedIntegrations.length === 0 || loading || locked
                }
                onClick={schedule('draft')}
                className="relative cursor-pointer disabled:cursor-not-allowed px-[20px] h-[44px] bg-btnSimple justify-center items-center flex rounded-[8px] text-[15px] font-semibold"
              >
                {loading && (
                  <div className="absolute left-[50%] top-[50%] translate-y-[-50%] translate-x-[-50%]">
                    <div className="animate-spin h-[20px] w-[20px] border-4 border-textColor border-t-transparent rounded-full" />
                  </div>
                )}
                <div className={clsx(loading && 'invisible')}>
                  {t('save_as_draft', 'Save as draft')}
                </div>
              </button>
            )}
            {addEditSets && (
              <button
                className="text-white text-[15px] font-semibold min-w-[180px] btnSub disabled:cursor-not-allowed disabled:opacity-80 outline-hidden gap-[8px] flex justify-center items-center h-[44px] rounded-[8px] bg-[#38bdf8] ps-[20px] pe-[16px]"
                disabled={
                  selectedIntegrations.length === 0 || loading || locked
                }
                onClick={schedule('draft')}
              >
                {t('save_set', 'Save Set')}
              </button>
            )}
            {!addEditSets && (
              <div className="group cursor-pointer relative flex">
                <button
                  disabled={loading || locked}
                  // Not `aria-disabled`: without a channel the button still
                  // does something, it leads to the channels.
                  data-no-channel={selectedIntegrations.length === 0}
                  onClick={
                    selectedIntegrations.length === 0
                      ? showChannels
                      : schedule('schedule')
                  }
                  className={clsx(
                    // Dark text, as on every other sky button: white on it is 2:1.
                    'text-[#06222e] relative btnSub data-[no-channel=true]:opacity-80 disabled:cursor-not-allowed disabled:opacity-80 outline-hidden gap-[8px] flex justify-center items-center h-[44px] bg-[#38bdf8] ps-[20px]',
                    // The arrow beside it hides while it is disabled
                    // (global.css `.btnSub:disabled + button`), and without a
                    // channel.
                    dummy ||
                      selectedIntegrations.length === 0 ||
                      loading ||
                      locked
                      ? 'min-w-[180px] rounded-[8px] pe-[16px]'
                      : 'min-w-[144px] rounded-s-[8px] pe-[12px]'
                  )}
                >
                  {loading && (
                    <div className="absolute left-[50%] top-[50%] translate-y-[-50%] translate-x-[-50%]">
                      <div className="animate-spin h-[20px] w-[20px] border-4 border-[#06222e] border-t-transparent rounded-full" />
                    </div>
                  )}
                  <div
                    className={clsx(
                      'text-[15px] font-semibold',
                      loading && 'invisible'
                    )}
                  >
                    {selectedIntegrations.length === 0
                      ? t('composer_select_channel_first', 'Select a channel first')
                      : dummy
                      ? t('create_output', 'Create output')
                      : !existingData?.integration
                      ? t('add_to_calendar', 'Add to Calendar')
                      : existingData?.posts?.[0]?.state === 'DRAFT'
                      ? t('schedule', 'Schedule')
                      : t('update', 'Update')}
                  </div>
                </button>
                {!dummy && (
                  <button
                    type="button"
                    aria-label={t('more_publish_options', 'More publishing options')}
                    aria-haspopup="true"
                    aria-expanded={postNowOpen}
                    data-testid="post-now-toggle"
                    disabled={
                      selectedIntegrations.length === 0 || loading || locked
                    }
                    onClick={() => setPostNowOpen((open) => !open)}
                    className="btnSub disabled:cursor-not-allowed disabled:opacity-80 outline-hidden flex justify-center items-center h-[44px] w-[36px] rounded-e-[8px] bg-[#38bdf8] border-s border-white/25 pt-[4px]"
                  >
                    <DropdownArrowSmallIcon
                      className={clsx(
                        'text-[#06222e]',
                        !assistantOpen && 'group-hover:rotate-180',
                        postNowOpen && 'rotate-180'
                      )}
                    />
                  </button>
                )}

                {!dummy && (
                  <button
                    onClick={schedule('now')}
                    disabled={
                      selectedIntegrations.length === 0 || loading || locked
                    }
                    data-testid="post-now"
                    className={clsx(
                      'rounded-[8px] z-300 disabled:cursor-not-allowed disabled:opacity-80 hidden absolute bottom-full left-[-12px] p-[12px] w-[206px] bg-white/3',
                      !assistantOpen &&
                        'group-hover:flex group-focus-within:flex',
                      postNowOpen && 'flex!'
                    )}
                  >
                    <div className="text-white rounded-[8px] bg-[#D82D7E] h-[44px] w-full flex justify-center items-center post-now">
                      {t('post_now', 'Post now')}
                    </div>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      {!dummy && !disableComposerChat && <ComposerChat onOpenChange={assistantOpenChange} />}
    </div>
  );
};

const Scrollable: FC<{
  className: string;
  scrollClasses: string;
  children: ReactNode;
}> = ({ className, scrollClasses, children }) => {
  const ref = useRef(undefined);
  const hasScroll = useHasScroll(ref);
  return (
    <div className={clsx(className, hasScroll && scrollClasses)} ref={ref}>
      {children}
    </div>
  );
};
