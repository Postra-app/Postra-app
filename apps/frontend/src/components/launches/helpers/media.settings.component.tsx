'use client';

import { EventEmitter } from 'events';
import i18next from 'i18next';
import React, { FC, useCallback, useEffect, useRef, useState } from 'react';
import { TopTitle } from '@gitroom/frontend/components/launches/helpers/top.title.component';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { safeMediaUrl } from '@gitroom/helpers/utils/safe.media.url';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { AiLockBadge, useAiGate } from '@gitroom/frontend/components/ai/use-ai-unlock';
const postUrlEmitter = new EventEmitter();

export const MediaSettingsLayout = () => {
  const [showPostSelector, setShowPostSelector] = useState(false);
  const [media, setMedia] = useState(undefined);
  const [callback, setCallback] = useState<{
    callback: (tag: {
      id: string;
      name: string;
      path: string;
      thumbnail: string;
      alt: string;
    }) => void;
    // eslint-disable-next-line @typescript-eslint/no-empty-function
  } | null>({
    callback: (params: {
      id: string;
      name: string;
      path: string;
      thumbnail: string;
      alt: string;
    }) => {},
  } as any);
  useEffect(() => {
    postUrlEmitter.on(
      'show',
      (params: {
        media: any;
        callback: (url: {
          id: string;
          name: string;
          path: string;
          thumbnail: string;
          alt: string;
        }) => void;
      }) => {
        setCallback(params);
        setMedia(params.media);
        setShowPostSelector(true);
      }
    );
    return () => {
      setShowPostSelector(false);
      setCallback(null);
      setMedia(undefined);
      postUrlEmitter.removeAllListeners();
    };
  }, []);
  const close = useCallback(() => {
    setShowPostSelector(false);
    setCallback(null);
    setMedia(undefined);
  }, []);
  if (!showPostSelector) {
    return <></>;
  }
  return (
    <MediaComponentInner
      media={media}
      onClose={close}
      onSelect={callback?.callback!}
    />
  );
};

export const useMediaSettings = () => {
  return useCallback((media: any) => {
    return new Promise((resolve) => {
      postUrlEmitter.emit('show', {
        media,
        callback: (value: any) => {
          resolve(value);
        },
      });
    });
  }, []);
};

// readyState HAVE_CURRENT_DATA: the frame at currentTime is decoded.
const HAVE_CURRENT_DATA = 2;
export const FRAME_WAIT_MS = 10_000;

export const waitForDecodedFrame = (
  video: HTMLVideoElement,
  ms = FRAME_WAIT_MS
) =>
  new Promise<void>((resolve, reject) => {
    const ready = () =>
      video.readyState >= HAVE_CURRENT_DATA &&
      !video.seeking &&
      video.videoWidth > 0 &&
      video.videoHeight > 0;
    if (ready()) {
      resolve();
      return;
    }
    const events = ['loadeddata', 'seeked', 'canplay'];
    const stop = () => {
      clearTimeout(timer);
      events.forEach((name) => video.removeEventListener(name, check));
    };
    const check = () => {
      if (!ready()) return;
      stop();
      resolve();
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error('No decoded video frame'));
    }, ms);
    events.forEach((name) => video.addEventListener(name, check));
  });

export const CreateThumbnail: FC<{
  onSelect: (blob: Blob, timestampMs: number) => void;
  media:
    | {
        id: string;
        name: string;
        path: string;
        thumbnail?: string;
        alt?: string;
      }
    | undefined;
  altText?: string;
  onAltTextChange?: (altText: string) => void;
}> = (props) => {
  const { onSelect, media } = props;
  const { backendUrl } = useVariables();
  const t = useT();
  const toaster = useToaster();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isLoaded, setIsLoaded] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);

  const handleLoadedMetadata = useCallback(() => {
    setDuration(videoRef?.current?.duration);
    setIsLoaded(true);
  }, []);

  const handleTimeUpdate = useCallback(() => {
    setCurrentTime(videoRef?.current?.currentTime);
  }, []);

  const handleSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
      setCurrentTime(time);
    }
  }, []);

  const captureFrame = useCallback(async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    setIsCapturing(true);
    try {
      // The button shows once the metadata is in, which can be before the
      // browser has decoded a frame (WebKit, a slow connection): drawing
      // then gives an empty image.
      await waitForDecodedFrame(video);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No 2D canvas context');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      // The time of the frame drawn, not of wherever the video is once the
      // image has been encoded.
      const timestampMs = Math.round(video.currentTime * 1000);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.8)
      );
      if (!blob?.size) throw new Error('The frame came out empty');
      onSelect(blob, timestampMs);
    } catch (error) {
      // Also a canvas the browser will not export (a file served without
      // CORS headers taints it).
      console.error('Error capturing frame:', error);
      toaster.show(
        t(
          'thumbnail_capture_failed',
          'Could not take a frame from this video. The file may be hosted somewhere that blocks it.'
        ),
        'warning'
      );
    } finally {
      setIsCapturing(false);
    }
  }, [onSelect, toaster, t]);

  const formatTime = useCallback((seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }, []);

  if (!media) return null;

  return (
    <div className="flex flex-col space-y-4">
      <div className="relative bg-black rounded-lg overflow-hidden">
        <video
          ref={videoRef}
          src={
            backendUrl + '/public/stream?url=' + encodeURIComponent(media.path)
          }
          className="w-full h-[200px] object-contain"
          onLoadedMetadata={handleLoadedMetadata}
          onTimeUpdate={handleTimeUpdate}
          muted
          preload="auto"
          crossOrigin="anonymous"
        />
        <canvas ref={canvasRef} className="hidden" />
      </div>

      {isLoaded && (
        <>
          <div className="flex flex-col space-y-2">
            <input
              type="range"
              min="0"
              max={duration}
              step="0.1"
              value={currentTime}
              onChange={handleSeek}
              disabled={isCapturing}
              className="w-full h-2 bg-fifth rounded-lg appearance-none cursor-pointer slider"
              style={{
                background: `linear-gradient(to right, #4f46e5 0%, #4f46e5 ${
                  (currentTime / duration) * 100
                }%, #374151 ${(currentTime / duration) * 100}%, #374151 100%)`,
              }}
            />
            <div className="flex justify-between text-sm text-textColor">
              <span>{formatTime(currentTime)}</span>
              <span>{formatTime(duration)}</span>
            </div>
          </div>

          <div className="flex justify-center">
            <button
              onClick={captureFrame}
              disabled={isCapturing}
              className="bg-forth text-white px-6 py-2 rounded-lg hover:bg-opacity-80 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isCapturing ? 'Capturing...' : 'Select This Frame'}
            </button>
          </div>
        </>
      )}

      <style jsx>{`
        .slider::-webkit-slider-thumb {
          appearance: none;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          background: #4f46e5;
          cursor: pointer;
          border: 2px solid #ffffff;
          box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
        }

        .slider::-moz-range-thumb {
          width: 20px;
          height: 20px;
          border-radius: 50%;
          background: #4f46e5;
          cursor: pointer;
          border: 2px solid #ffffff;
          box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
        }
      `}</style>
    </div>
  );
};

export const MediaComponentInner: FC<{
  onClose: () => void;
  onSelect: (media: {
    id: string;
    name: string;
    path: string;
    thumbnail: string;
    alt: string;
  }) => void;
  media:
    | {
        id: string;
        name: string;
        path: string;
        thumbnail: string;
        alt: string;
        thumbnailTimestamp?: number;
      }
    | undefined;
}> = (props) => {
  const { onClose, onSelect, media } = props;
  const setActivateExitButton = useLaunchStore((e) => e.setActivateExitButton);
  // The post the image goes with (its first part), for the alt text's language.
  const postText = useLaunchStore((e) => e.global?.[0]?.content || '');
  const newFetch = useFetch();
  const [newThumbnail, setNewThumbnail] = useState<string | null>(null);
  // The frame itself. Reading it back through fetch(blob:) is refused by
  // production's connect-src, which allows no blob: URLs.
  const [newThumbnailBlob, setNewThumbnailBlob] = useState<Blob | null>(null);
  const [isEditingThumbnail, setIsEditingThumbnail] = useState(false);
  const [altText, setAltText] = useState<string>(media?.alt || '');
  const [altBusy, setAltBusy] = useState(false);
  const user = useUser();
  const t = useT();
  const aiLocked = useAiGate();
  const toaster = useToaster();
  const [loading, setLoading] = useState(false);
  const [thumbnail, setThumbnail] = useState<string | null>(
    props.media?.thumbnail || null
  );
  const [thumbnailTimestamp, setThumbnailTimestamp] = useState<number | null>(
    props.media?.thumbnailTimestamp || null
  );

  useEffect(() => {
    setActivateExitButton(false);
    return () => {
      setActivateExitButton(true);
    };
  }, []);

  const save = useCallback(async () => {
    setLoading(true);
    let path = thumbnail || '';
    if (newThumbnailBlob) {
      const formData = new FormData();
      formData.append('file', newThumbnailBlob, 'media.jpg');
      formData.append('preventSave', 'true');
      // A refused or lost upload used to save the video with no thumbnail
      // and close the dialog as if it had worked.
      const uploaded = await newFetch('/media/upload-simple', {
        method: 'POST',
        body: formData,
      })
        .then(async (res) =>
          res.ok ? ((await res.json()) as { path?: string }).path : undefined
        )
        .catch((): undefined => undefined);
      if (!uploaded) {
        toaster.show(t('upload_failed', 'Image upload failed'), 'warning');
        setLoading(false);
        return;
      }
      path = uploaded;
    }

    const media = await (
      await newFetch('/media/information', {
        method: 'POST',
        body: JSON.stringify({
          id: props.media.id,
          alt: altText,
          thumbnail: path,
          thumbnailTimestamp: thumbnailTimestamp,
        }),
      })
    ).json();

    onSelect(media);
    onClose();
  }, [altText, newThumbnailBlob, thumbnail, thumbnailTimestamp, toaster, t]);

  return (
    <div className="mt-[10px] flex flex-col gap-[20px]">
      <div className="flex flex-col space-y-2">
        <div className="flex items-center justify-between gap-[10px]">
          <label htmlFor="media-alt-text" className="text-sm text-textColor font-medium">
            {t('alt_text_label', 'Alt text (for accessibility)')}
          </label>
          {/* The field has always been here with nothing to fill it, so most
              posts go out without any. One call, one sentence, editable. */}
          {/* AI in the plan only: without it the button ended in a refusal. */}
          {!!user?.tier?.ai && !hasExtension(media?.path, 'mp4') && media?.id && (
            <button
              type="button"
              disabled={altBusy}
              onClick={async () => {
                if (aiLocked()) return;
                setAltBusy(true);
                try {
                  // The alt text is in the language of the post it goes with.
                  const res = await newFetch(`/media/${media.id}/alt-text`, {
                    method: 'POST',
                    body: JSON.stringify({
                      text: postText,
                      language: i18next.resolvedLanguage || undefined,
                    }),
                  });
                  if (!res.ok) throw new Error(String(res.status));
                  const data = (await res.json()) as { alt: string };
                  if (data?.alt) setAltText(data.alt);
                } catch {
                  toaster.show(
                    t(
                      'alt_text_failed',
                      'Could not describe the image - write the alt text yourself.'
                    ),
                    'warning'
                  );
                } finally {
                  setAltBusy(false);
                }
              }}
              className="text-[12px] px-2 py-1 rounded-sm bg-newColColor text-newTextColor/80 hover:bg-white/[0.08] transition-colors disabled:opacity-50"
            >
              {altBusy
                ? t('alt_text_running', 'Looking at the image…')
                : t('alt_text_generate', 'Describe it for me')}
              <AiLockBadge className="ms-1" />
            </button>
          )}
        </div>
        <input
          id="media-alt-text"
          type="text"
          value={altText}
          onChange={(e) => setAltText(e.target.value)}
          placeholder={t(
            'alt_text_placeholder',
            'Describe the image/video content...'
          )}
          className="w-full px-3 py-2 bg-fifth border border-tableBorder rounded-lg text-textColor placeholder-gray-400 focus:outline-hidden focus:ring-2 focus:ring-forth focus:border-transparent"
        />
      </div>
      {hasExtension(media?.path, 'mp4') && (
        <>
          {/* Alt Text Input */}
          <div>
            {!isEditingThumbnail ? (
              <div className="flex flex-col">
                {/* Show existing thumbnail if it exists */}
                {(newThumbnail || thumbnail) && (
                  <div className="flex flex-col space-y-2">
                    <span className="text-sm text-textColor">
                      Current Thumbnail:
                    </span>
                    <img
                      src={safeMediaUrl(newThumbnail || thumbnail)}
                      alt="Current thumbnail"
                      className="max-w-full max-h-[500px] object-contain rounded-lg border border-tableBorder"
                    />
                  </div>
                )}

                {/* Action Buttons */}
                <div className="flex space-x-2">
                  <button
                    disabled={loading}
                    onClick={() => setIsEditingThumbnail(true)}
                    className="bg-third text-textColor px-6 py-2 rounded-lg hover:bg-opacity-80 transition-all flex-1 border border-tableBorder"
                  >
                    {media.thumbnail || newThumbnail
                      ? 'Edit Thumbnail'
                      : 'Create Thumbnail'}
                  </button>
                  {(thumbnail || newThumbnail) && (
                    <button
                      disabled={loading}
                      onClick={() => {
                        setNewThumbnail(null);
                        setNewThumbnailBlob(null);
                        setThumbnail(null);
                      }}
                      className="bg-red-600 text-white px-6 py-2 rounded-lg hover:bg-opacity-80 transition-all flex-1 border border-red-700"
                    >
                      Clear Thumbnail
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div>
                {/* Back button */}
                <div className="flex justify-start">
                  <button
                    onClick={() => setIsEditingThumbnail(false)}
                    className="text-textColor hover:text-white transition-colors flex items-center space-x-2"
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <path
                        d="M19 12H5M12 19L5 12L12 5"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span>Back</span>
                  </button>
                </div>

                {/* Thumbnail Editor */}
                <CreateThumbnail
                  onSelect={(blob: Blob, timestampMs: number) => {
                    // The URL is only for the preview; the upload sends the blob.
                    setNewThumbnail(URL.createObjectURL(blob));
                    setNewThumbnailBlob(blob);
                    setThumbnailTimestamp(timestampMs);
                    setIsEditingThumbnail(false);
                  }}
                  media={media}
                  altText={altText}
                  onAltTextChange={setAltText}
                />
              </div>
            )}
          </div>
        </>
      )}

      {!isEditingThumbnail && (
        <div className="flex space-x-2 mt-[20px]!">
          <button
            disabled={loading}
            onClick={onClose}
            className="flex-1 bg-gray-600 text-white px-6 py-2 rounded-lg hover:bg-opacity-80 transition-all"
          >
            Cancel
          </button>
          <button
            onClick={save}
            className="flex-1 bg-forth text-white px-6 py-2 rounded-lg hover:bg-opacity-80 transition-all"
          >
            Save Changes
          </button>
        </div>
      )}
    </div>
  );
};
