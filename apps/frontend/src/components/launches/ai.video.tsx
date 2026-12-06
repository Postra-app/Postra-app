import { Button } from '@gitroom/frontend/components/ui/button';
import React, { FC, useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import Loading from '@gitroom/frontend/components/layout/loading';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import useSWR from 'swr';
import { VideoWrapper } from '@gitroom/frontend/components/videos/video.render.component';
import { FormProvider, useForm } from 'react-hook-form';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { VideoContextWrapper } from '@gitroom/frontend/components/videos/video.context.wrapper';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { LockIcon, useAiUnlock } from '@gitroom/frontend/components/ai/use-ai-unlock';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { createPortal } from 'react-dom';
import { useAiError } from '@gitroom/frontend/components/ai/use-ai-error';
import { isFetchHandledError } from '@gitroom/helpers/utils/fetch.errors';

// How long the composer follows a clip: the model gets ten minutes, and a
// clip whose server process restarts is finished by another one.
const VIDEO_WAIT_MS = 25 * 60 * 1000;
// How often the composer asks where a clip stands.
const VIDEO_RESULT_EVERY_MS = 10 * 1000;

export const Modal: FC<{
  close: () => void;
  type: any;
  setLoading: (loading: boolean) => void;
  onChange: (params: { id: string; path: string }) => void;
  // A clip is being made on the server (true) or is done or failed (false).
  onMaking?: (making: boolean) => void;
}> = (props) => {
  const { type, onChange, close, setLoading, onMaking } = props;
  const fetch = useFetch();
  const setLocked = useLaunchStore((state) => state.setLocked);
  const form = useForm();
  const [position, setPosition] = useState('vertical');
  const toaster = useToaster();
  const t = useT();
  const showAiError = useAiError();

  const loadCredits = useCallback(async () => {
    return (
      await fetch(`/copilot/credits?type=ai_videos`, {
        method: 'GET',
      })
    ).json();
  }, []);

  // Its own key: 'copilot-credits' is the Studio image generator's, and the
  // first one opened showed its count in the other.
  const { data, mutate } = useSWR('copilot-credits-videos', loadCredits);

  const generate = useCallback(async () => {
    // validate before locking the composer — a failed validation used to
    // leave the editor locked forever
    const customParams = form.getValues();
    if (!(await form.trigger())) {
      toaster.show(
        t('fill_required_fields', 'Fill in all required fields'),
        'warning'
      );
      return;
    }

    const request = JSON.stringify({
      type: type.identifier,
      output: position,
      customParams,
    });
    const saved = (media: { id: string; path: string }) => {
      onMaking?.(false);
      onChange({ id: media.id, path: media.path });
      mutate();
      toaster.show(
        t(
          'video_generation_saved',
          'Video created and saved to your media library.'
        ),
        'success'
      );
    };
    // The server makes the clip (a few minutes) and keeps it in the media
    // library even if this window or the composer is closed; meanwhile the
    // composer stays usable. Ask where it stands - a read that never makes a
    // clip or spends a credit - and attach it when it is there.
    const follow = () => {
      onMaking?.(true);
      void (async () => {
        const until = Date.now() + VIDEO_WAIT_MS;
        while (Date.now() < until) {
          await new Promise((r) => setTimeout(r, VIDEO_RESULT_EVERY_MS));
          let answer: {
            status?: string;
            message?: string;
            media?: { id: string; path: string };
          };
          try {
            const res = await fetch(`/media/generate-video/result`, {
              method: 'POST',
              body: request,
            });
            if (!res.ok) continue;
            answer = await res.json();
          } catch {
            continue;
          }
          if (answer?.status === 'pending') continue;
          if (answer?.status === 'done' && answer.media?.id) {
            saved(answer.media);
            return;
          }
          // Failed (the reason from the server; the credit was handed back)
          // or gone. Stopping quietly left the wait on screen for good.
          onMaking?.(false);
          mutate();
          toaster.show(
            answer?.message ||
              t(
                'video_generation_failed',
                'Could not generate the video, please try again.'
              ),
            'warning'
          );
          return;
        }
        // Past the wait the clip may still come: it is in the media library
        // when it does.
        onMaking?.(false);
      })();
    };
    setLoading(true);
    close();
    setLocked(true);
    try {
      // Both calls used to be turned into a generic Error, so running out of
      // video credits or hitting a plan limit read as "please try again".
      const allowed = await fetch(
        `/media/generate-video/${type.identifier}/allowed`
      );
      if (!allowed.ok) {
        await showAiError(
          allowed,
          t(
            'video_generation_failed',
            'Could not generate the video, please try again.'
          )
        );
        return;
      }
      const started = await fetch(`/media/generate-video/start`, {
        method: 'POST',
        body: request,
      });
      if (!started.ok) {
        await showAiError(
          started,
          t(
            'video_generation_failed',
            'Could not generate the video, please try again.'
          )
        );
        return;
      }
      const answer: { status?: string; media?: { id: string; path: string } } =
        await started.json();
      if (answer?.status === 'done' && answer.media?.id) {
        saved(answer.media);
        return;
      }
      mutate();
      toaster.show(
        t(
          'video_generation_started',
          'Your video is being made. It takes a few minutes and will be added here and to your media library.'
        ),
        'success'
      );
      follow();
    } catch (e) {
      // Already reported by the shared fetch; a second toast contradicted it.
      if (isFetchHandledError(e)) return;
      console.error('[Postra:ai-video] generate failed', e);
      toaster.show(
        t(
          'video_generation_failed',
          'Could not generate the video, please try again.'
        ),
        'warning'
      );
    } finally {
      setLocked(false);
      setLoading(false);
    }
  }, [type, position, showAiError, t, mutate, onMaking]);

  return (
    // Start with an empty prompt — we no longer copy the post's text field.
    <VideoContextWrapper.Provider value={{ value: '' }}>
      <form
        onSubmit={form.handleSubmit(generate)}
        className="flex flex-col gap-[10px]"
      >
        {createPortal(
          <>
            {t('ai_videos_left', '{n} video credits left').replace(
              '{n}',
              String(data?.credits || 0)
            )}
          </>,
          document.querySelector('.top-title-content') ||
            document.createElement('div')
        )}
        <FormProvider {...form}>
          <div>
            <div className="relative h-[400px]">
              <div className="absolute left-0 top-0 w-full h-full overflow-hidden overflow-y-auto">
                <div className="mt-[10px] flex w-full justify-center items-center gap-[10px]">
                  <div className="flex-1 flex">
                    <Button
                      className="flex-1!"
                      onClick={() => setPosition('vertical')}
                      secondary={position === 'horizontal'}
                    >
                      Vertical (Stories, Reels)
                    </Button>
                  </div>
                  <div className="flex-1 flex mt-[10px]">
                    <Button
                      className="flex-1!"
                      onClick={() => setPosition('horizontal')}
                      secondary={position === 'vertical'}
                    >
                      Horizontal (Normal Post)
                    </Button>
                  </div>
                </div>
                <VideoWrapper identifier={type.identifier} />
              </div>
            </div>
            <div className="flex">
              <Button type="submit" className="flex-1">
                Generate
              </Button>
            </div>
          </div>
        </FormProvider>
      </form>
    </VideoContextWrapper.Provider>
  );
};

const AiVideoModal: FC<{
  list: any[];
  close: () => void;
  setLoading: (loading: boolean) => void;
  onChange: (params: { id: string; path: string }) => void;
  onMaking: (making: boolean) => void;
}> = (props) => {
  const { list, close, setLoading, onChange, onMaking } = props;
  const t = useT();
  const [type, setType] = useState<any | null>(
    list.length === 1 ? list[0] : null
  );

  if (!type) {
    return (
      <div className="flex flex-col gap-[10px]">
        <div className="text-[14px]">
          {t('choose_a_video_type', 'Choose a video type')}
        </div>
        {list.map((p) => (
          <Button key={p.identifier} type="button" onClick={() => setType(p)}>
            {p.title}
          </Button>
        ))}
      </div>
    );
  }

  return (
    <Modal
      type={type}
      close={close}
      setLoading={setLoading}
      onChange={onChange}
      onMaking={onMaking}
    />
  );
};

export const AiVideo: FC<{
  value: string;
  onChange: (params: { id: string; path: string }) => void;
}> = (props) => {
  const t = useT();
  const { onChange } = props;
  const [loading, setLoading] = useState(false);
  // A clip takes minutes; the notice that it started goes after a few
  // seconds, so a status stays beside the button until it is attached.
  const [making, setMaking] = useState(false);
  const fetch = useFetch();
  const modals = useModals();
  const toast = useToaster();
  const aiHour = useAiUnlock();
  // A clip arrives minutes after it was asked for. The composer's onChange
  // from that moment adds it to the media list of that moment, dropping
  // anything added since; the latest one is used, and none once the
  // composer is gone (the clip is in the library and announced).
  const latestOnChange = useRef<typeof onChange | null>(onChange);
  latestOnChange.current = onChange;
  useEffect(
    () => () => {
      latestOnChange.current = null;
    },
    []
  );
  const attach = useCallback((media: { id: string; path: string }) => {
    latestOnChange.current?.(media);
  }, []);

  const loadVideoList = useCallback(async () => {
    // /media/video-options can come back with an empty body (no options
    // configured). Guard the parse so it resolves to [] instead of throwing —
    // an unguarded .json() on an empty response rejects the SWR fetcher, which
    // fires the global "something went wrong" toast on every composer open.
    const response = await fetch('/media/video-options');
    if (!response.ok) {
      return [];
    }
    const text = await response.text();
    if (!text) {
      return [];
    }
    const list = JSON.parse(text);
    return Array.isArray(list)
      ? list.filter((f: any) => f.placement === 'text-to-image')
      : [];
  }, []);

  const { isLoading, data } = useSWR('load-videos-ai', loadVideoList, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    refreshWhenHidden: false,
    revalidateIfStale: false,
    refreshWhenOffline: false,
    keepPreviousData: true,
  });

  const openVideoModal = useCallback(() => {
    if (loading || !data?.length) {
      return;
    }
    if (aiHour.locked) {
      toast.show(
        t('ai_unlocks_at', 'AI tools unlock at {{time}}, one hour after signup.', {
          time: aiHour.at,
        }),
        'warning'
      );
      return;
    }
    modals.openModal({
      title: <div className="top-title-content" />,
      children: (close) => (
        <AiVideoModal
          list={data}
          onChange={attach}
          setLoading={setLoading}
          onMaking={setMaking}
          close={close}
        />
      ),
    });
  }, [loading, data, attach, aiHour.locked, aiHour.at]);

  if (isLoading || data?.length === 0) {
    return null;
  }

  return (
    <div className="relative flex items-center gap-[8px]">
      {/* A button with its words always shown: below 1560 px the label used
          to hide, leaving a bare icon on a div — no name, no keyboard. */}
      <button
        type="button"
        onClick={openVideoModal}
        aria-label={
          aiHour.locked
            ? t('ai_video_unlocks_at', 'AI Video, unlocks at {{time}}', { time: aiHour.at })
            : t('ai_video', 'AI Video')
        }
        title={
          aiHour.locked
            ? t('ai_video_unlocks_at', 'AI Video, unlocks at {{time}}', { time: aiHour.at })
            : t('ai_video', 'AI Video')
        }
        className={clsx(
          'cursor-pointer h-[30px] rounded-[6px] justify-center items-center flex bg-newColColor px-[8px]'
        )}
      >
        {loading && (
          <div className="absolute inset-s-[50%] translate-x-[-50%]">
            <Loading height={30} width={30} type="spin" color="#fff" />
          </div>
        )}
        <div
          className={clsx(
            'flex gap-[5px] items-center',
            loading && 'invisible'
          )}
        >
          <div>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
            >
              <g clipPath="url(#clip0_2352_53058)">
                <path
                  d="M8.06916 14.1663V2.04134M4.97208 14.1663V11.1351M4.97208 5.07259V2.04134M11.1662 14.1663V11.1351M9.09973 2.02152L4.8482 2.04134C3.80748 2.04134 3.28712 2.04134 2.88962 2.23957C2.53997 2.41394 2.25569 2.69218 2.07754 3.0344C1.875 3.42345 1.875 3.93275 1.875 4.95134L1.875 11.2563C1.875 12.2749 1.875 12.7842 2.07754 13.1733C2.25569 13.5155 2.53997 13.7937 2.88962 13.9681C3.28712 14.1663 3.80748 14.1663 4.8482 14.1663H11.2901C12.3308 14.1663 12.8512 14.1663 13.2487 13.9681C13.5984 13.7937 13.8826 13.5155 14.0608 13.1733C14.2633 12.7842 14.2633 12.2749 14.2633 11.2563V7.61426M1.875 5.07259L9.09973 5.06116M1.875 11.1351H14.2633M12.8141 1.20801L12.3949 2.02152C12.253 2.29684 12.1821 2.4345 12.0873 2.55379C12.0032 2.65965 11.9054 2.75455 11.7963 2.83614C11.6734 2.92809 11.5315 2.99692 11.2478 3.13458L10.4094 3.54134L11.2478 3.9481C11.5315 4.08576 11.6734 4.15459 11.7963 4.24654C11.9054 4.32814 12.0032 4.42303 12.0873 4.52889C12.1821 4.64818 12.253 4.78584 12.3949 5.06116L12.8141 5.87467L13.2333 5.06116C13.3751 4.78584 13.4461 4.64818 13.5408 4.52889C13.6249 4.42303 13.7227 4.32814 13.8318 4.24654C13.9548 4.15459 14.0966 4.08576 14.3804 3.9481L15.2188 3.54134L14.3804 3.13458C14.0966 2.99692 13.9548 2.92809 13.8318 2.83614C13.7227 2.75455 13.6249 2.65965 13.5408 2.55379C13.4461 2.4345 13.3751 2.29684 13.2333 2.02152L12.8141 1.20801Z"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
              <defs>
                <clipPath id="clip0_2352_53058">
                  <rect width="16" height="16" fill="currentColor" />
                </clipPath>
              </defs>
            </svg>
          </div>
          <div className="text-[10px] font-semibold block whitespace-nowrap">
            {t('ai_video', 'AI Video')}
          </div>
          {/* The hour after signup, shown before a click: a lock and the
              time it ends. */}
          {aiHour.locked && (
            <div className="flex items-center gap-[2px] text-[10px] opacity-80">
              <LockIcon />
              {aiHour.at}
            </div>
          )}
        </div>
      </button>
      {making && (
        <div
          role="status"
          className="flex items-center gap-[6px] text-[11px] text-newTextColor/70 whitespace-nowrap"
        >
          <Loading height={14} width={14} type="spin" color="#38bdf8" />
          {t(
            'ai_video_making',
            'Generating your video, about 2-3 minutes'
          )}
        </div>
      )}
    </div>
  );
};
