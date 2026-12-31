'use client';

import { FC, useCallback, useEffect, useRef, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { StudioIcon } from '@gitroom/frontend/components/studio/studio-icons';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useMediaDirectory } from '@gitroom/react/helpers/use.media.directory';
import { VideoFrame } from '@gitroom/react/helpers/video.frame';
import {
  LibraryMedia,
  VideoLibraryPicker,
} from '@gitroom/frontend/components/video-studio/video-library-picker';
import {
  JOIN_MAX_CLIPS,
  JoinClip,
  JoinShape,
  joinProblem,
  joinRequest,
  moveClip,
} from '@gitroom/frontend/components/video-studio/join-request';
import {
  studioFailed,
} from '@gitroom/frontend/components/studio/studio-action';

interface VideoJoinProps {
  onReady: (media: { id: string; path: string }) => void;
}

const POLL_MS = 3000;
// The server gives a video fifteen minutes at most.
const POLL_LIMIT = (16 * 60 * 1000) / POLL_MS;

let rowSeq = 0;

/**
 * "Join clips" - several clips from the library become one video: in the
 * order shown, each cut to a part of itself, with a line of text, and an end
 * card with the Brand Kit's logo. The server puts it together
 * (POST /media/video-montage/start, the job the assistant starts too) and
 * saves it to the library; this tab only describes it and waits.
 */
export const VideoJoin: FC<VideoJoinProps> = ({ onReady }) => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const mediaDirectory = useMediaDirectory();

  const [clips, setClips] = useState<JoinClip[]>([]);
  const [shape, setShape] = useState<JoinShape>('auto');
  const [cardOn, setCardOn] = useState(false);
  const [cardText, setCardText] = useState('');
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);

  // A video still being made when the tab goes away is finished by the
  // server all the same; only the waiting stops.
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    []
  );

  const addClip = useCallback((media: LibraryMedia) => {
    setClips((list) =>
      list.length >= JOIN_MAX_CLIPS
        ? list
        : [
            ...list,
            {
              key: `clip-${++rowSeq}`,
              id: media.id,
              path: media.path,
              poster: media.thumbnail || media.poster,
              name: media.originalName,
              start: '',
              end: '',
              caption: '',
            },
          ]
    );
    setPicking(false);
  }, []);

  const change = useCallback(
    (key: string, field: 'start' | 'end' | 'caption', value: string) =>
      setClips((list) =>
        list.map((clip) =>
          clip.key === key ? { ...clip, [field]: value } : clip
        )
      ),
    []
  );

  const join = useCallback(async () => {
    const problem = joinProblem(clips);
    if (problem) {
      toaster.show(
        problem.kind === 'empty'
          ? t(
              'video_join_need_clip',
              'Add at least one clip from your library.'
            )
          : problem.kind === 'number'
          ? t(
              'video_join_bad_number',
              'Clip {{n}}: start and end are seconds, for example 2 or 4.5.',
              { n: problem.clip }
            )
          : t(
              'video_join_bad_order',
              'Clip {{n}}: the end must be after the start.',
              { n: problem.clip }
            ),
        'warning'
      );
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/media/video-montage/start', {
        method: 'POST',
        body: JSON.stringify(
          joinRequest(clips, shape, { on: cardOn, text: cardText })
        ),
      });
      const started = await res.json().catch(() => ({}));
      if (!res.ok) {
        // The server's own sentence says what to change (a clip too short,
        // a video too long, another video still being made).
        toaster.show(
          typeof started?.message !== 'string'
            ? t(
                'video_join_failed',
                'Could not put the video together, please try again.'
              )
            : // The rate limiter answers in its own words, not ours.
            /^ThrottlerException/.test(started.message)
            ? t(
                'video_join_too_fast',
                'Too many tries in a short time. Wait a minute and try again.'
              )
            : started.message,
          'warning'
        );
        return;
      }
      for (let asked = 0; asked < POLL_LIMIT && alive.current; asked++) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        const result = await (
          await fetch('/media/video-montage/result', {
            method: 'POST',
            body: JSON.stringify({ id: started.id }),
          })
        )
          .json()
          .catch(() => ({}));
        if (result?.status === 'done' && result.media) {
          if (alive.current) {
            toaster.show(
              t(
                'video_join_done',
                'Your video is ready. It is in your media library.'
              ),
              'success'
            );
            onReady({ id: result.media.id, path: result.media.path });
          }
          return;
        }
        if (result?.status === 'failed' || result?.status === 'none') {
          toaster.show(
            result.message ||
              t(
                'video_join_failed',
                'Could not put the video together, please try again.'
              ),
            'warning'
          );
          return;
        }
      }
    } catch (err) {
      studioFailed('studio.video.join', err);
      toaster.show(
        t(
          'video_join_failed',
          'Could not put the video together, please try again.'
        ),
        'warning'
      );
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [clips, shape, cardOn, cardText, fetch, toaster, t, onReady]);

  const input =
    'text-xs px-2 h-[30px] rounded-sm bg-newColColor border border-newBorder text-textColor placeholder-textColor/50 focus:outline-hidden focus:border-forth disabled:opacity-50';

  return (
    <div className="relative flex flex-col gap-3 p-4" data-testid="video-join">
      <div className="text-xs text-textColor/70">
        {t(
          'video_join_intro',
          'Pick clips from your library. They play in this order. Leave start and end empty to use the whole clip.'
        )}
      </div>

      <ol className="flex flex-col gap-2">
        {clips.map((clip, index) => (
          <li
            key={clip.key}
            data-testid="video-join-clip"
            className="flex items-center gap-2 p-2 rounded-sm border border-newBorder bg-newColColor/40"
          >
            <span className="text-xs text-textColor/60 w-[16px] text-center">
              {index + 1}
            </span>
            <div className="relative w-[64px] h-[64px] shrink-0 rounded-sm overflow-hidden bg-black">
              <VideoFrame
                url={mediaDirectory.set(clip.path)}
                poster={clip.poster}
              />
            </div>
            <div className="flex-1 min-w-0 flex flex-col gap-1">
              <div className="flex items-center gap-2">
                {clip.name && (
                  <span
                    className="order-last text-[11px] text-textColor/60 truncate"
                    title={clip.name}
                  >
                    {clip.name}
                  </span>
                )}
                <input
                  inputMode="decimal"
                  aria-label={t(
                    'video_join_start',
                    'Clip {{n}}: start, in seconds',
                    { n: index + 1 }
                  )}
                  placeholder={t('video_join_start_short', 'Start (s)')}
                  value={clip.start}
                  disabled={busy}
                  onChange={(e) => change(clip.key, 'start', e.target.value)}
                  className={`${input} w-[84px]`}
                />
                <input
                  inputMode="decimal"
                  aria-label={t(
                    'video_join_end',
                    'Clip {{n}}: end, in seconds',
                    { n: index + 1 }
                  )}
                  placeholder={t('video_join_end_short', 'End (s)')}
                  value={clip.end}
                  disabled={busy}
                  onChange={(e) => change(clip.key, 'end', e.target.value)}
                  className={`${input} w-[84px]`}
                />
              </div>
              <input
                aria-label={t(
                  'video_join_caption',
                  'Clip {{n}}: text on the video',
                  { n: index + 1 }
                )}
                placeholder={t(
                  'video_join_caption_short',
                  'Text on this clip (optional)'
                )}
                maxLength={140}
                value={clip.caption}
                disabled={busy}
                onChange={(e) => change(clip.key, 'caption', e.target.value)}
                className={`${input} w-full`}
              />
            </div>
            <div className="flex flex-col gap-1 shrink-0">
              <button
                type="button"
                aria-label={t('video_join_up', 'Move clip {{n}} up', {
                  n: index + 1,
                })}
                disabled={busy || index === 0}
                onClick={() => setClips((list) => moveClip(list, index, -1))}
                className="text-xs w-[26px] h-[20px] rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] disabled:opacity-30"
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={t('video_join_down', 'Move clip {{n}} down', {
                  n: index + 1,
                })}
                disabled={busy || index === clips.length - 1}
                onClick={() => setClips((list) => moveClip(list, index, 1))}
                className="text-xs w-[26px] h-[20px] rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] disabled:opacity-30"
              >
                ↓
              </button>
            </div>
            <button
              type="button"
              aria-label={t('video_join_remove', 'Remove clip {{n}}', {
                n: index + 1,
              })}
              disabled={busy}
              onClick={() =>
                setClips((list) => list.filter((row) => row.key !== clip.key))
              }
              className="shrink-0 w-[26px] h-[26px] rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] disabled:opacity-30 flex items-center justify-center"
            >
              <StudioIcon name="close" size={12} />
            </button>
          </li>
        ))}
      </ol>

      <div>
        <button
          type="button"
          disabled={busy || clips.length >= JOIN_MAX_CLIPS}
          onClick={() => setPicking(true)}
          className="text-xs px-3 h-[30px] rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] transition-colors disabled:opacity-50"
        >
          {t('video_join_add', 'Add a clip ({{count}}/{{max}})', {
            count: clips.length,
            max: JOIN_MAX_CLIPS,
          })}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs text-textColor">
          {t('video_join_shape', 'Shape')}
          <select
            value={shape}
            disabled={busy}
            onChange={(e) => setShape(e.target.value as JoinShape)}
            className={input}
          >
            <option value="auto">
              {t('video_join_shape_auto', 'Same as the first clip')}
            </option>
            <option value="vertical">
              {t('video_join_shape_vertical', 'Vertical 9:16')}
            </option>
            <option value="horizontal">
              {t('video_join_shape_horizontal', 'Horizontal 16:9')}
            </option>
            <option value="square">
              {t('video_join_shape_square', 'Square 1:1')}
            </option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-textColor">
          <input
            type="checkbox"
            checked={cardOn}
            disabled={busy}
            onChange={(e) => setCardOn(e.target.checked)}
          />
          {t('video_join_card', 'End with your logo')}
        </label>
        {cardOn && (
          <input
            aria-label={t('video_join_card_text', 'Text under the logo')}
            placeholder={t(
              'video_join_card_text_short',
              'Text under the logo (optional)'
            )}
            maxLength={80}
            value={cardText}
            disabled={busy}
            onChange={(e) => setCardText(e.target.value)}
            className={`${input} flex-1 min-w-[180px]`}
          />
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button loading={busy} disabled={busy || !clips.length} onClick={join}>
          {t('video_join_button', 'Join clips')}
        </Button>
        {busy && (
          <span className="text-xs text-textColor/70" role="status">
            {t(
              'video_join_working',
              'Putting your video together. It takes a minute or two; you can leave this page, it will be in your media library.'
            )}
          </span>
        )}
      </div>

      {picking && (
        <div className="absolute inset-0 z-10">
          <VideoLibraryPicker
            onPick={addClip}
            onClose={() => setPicking(false)}
          />
        </div>
      )}
    </div>
  );
};
