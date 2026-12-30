'use client';

import React, {
  ChangeEvent,
  ClipboardEvent,
  FC,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@gitroom/frontend/components/ui/button';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { readResponseError } from '@gitroom/helpers/utils/response.error';
import { isVideoMedia } from '@gitroom/helpers/utils/media.type';
import { Media } from '@prisma/client';
import { useMediaDirectory } from '@gitroom/react/helpers/use.media.directory';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { listenForMediaBox } from '@gitroom/frontend/components/media/media-box-request';
import { useToaster } from '@gitroom/react/toaster/toaster';
import clsx from 'clsx';
import { VideoFrame } from '@gitroom/react/helpers/video.frame';
import {
  UploadCancelButton,
  useUppyUploader,
} from '@gitroom/frontend/components/media/new.uploader';
import { pickerAccept } from '@gitroom/frontend/components/media/accepted-types';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { AiImage } from '@gitroom/frontend/components/launches/ai.image';
import { DropFiles } from '@gitroom/frontend/components/layout/drop.files';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { ThirdPartyMedia } from '@gitroom/frontend/components/third-parties/third-party.media';
import { ReactSortable } from 'react-sortablejs';
import { MediaComponentInner } from '@gitroom/frontend/components/launches/helpers/media.settings.component';
import { AiVideo } from '@gitroom/frontend/components/launches/ai.video';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { ThirdPartyMediaLibrary } from '@gitroom/frontend/components/third-parties/third-party.media-library';
import { StudioWorkspace } from '@gitroom/frontend/components/studio/studio-workspace';
import Dashboard from '@uppy/react/dashboard';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PlusIcon,
  DeleteCircleIcon,
  CloseCircleIcon,
  DragHandleIcon,
  InsertMediaIcon,
  StudioIcon,
  VerticalDividerIcon,
  NoMediaIcon,
} from '@gitroom/frontend/components/ui/icons';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { useShallow } from 'zustand/react/shallow';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import { useDebounce } from 'use-debounce';
import { MediaStorageBar } from '@gitroom/frontend/components/media/media.storage.bar';
const PostDesignEditor = dynamic(
  () => import('@gitroom/frontend/components/design-editor/post-design-editor'),
  { ssr: false }
);
export const Pagination: FC<{
  current: number;
  totalPages: number;
  setPage: (num: number) => void;
}> = (props) => {
  const t = useT();

  const { current, totalPages, setPage } = props;

  const paginationItems = useMemo(() => {
    // Convert to 1-based for algorithm (current is 0-based)
    const c = current + 1;
    const m = totalPages;

    // If total pages <= 10, show all pages
    if (m <= 10) {
      return Array.from({ length: m }, (_, i) => i + 1);
    }

    const delta = 3;
    const left = c - delta;
    const right = c + delta + 1;
    const range: number[] = [];
    const rangeWithDots: (number | '...')[] = [];
    let l: number | undefined;

    // Build the range of pages to show
    for (let i = 1; i <= m; i++) {
      if (i === 1 || i === m || (i >= left && i < right)) {
        range.push(i);
      }
    }

    // Add dots where there are gaps
    for (const i of range) {
      if (l !== undefined) {
        if (i - l === 2) {
          rangeWithDots.push(l + 1);
        } else if (i - l !== 1) {
          rangeWithDots.push('...');
        }
      }
      rangeWithDots.push(i);
      l = i;
    }

    // Limit to maximum 10 items by trimming pages near edges if needed
    while (rangeWithDots.length > 10) {
      const currentIndex = rangeWithDots.findIndex((item) => item === c);
      if (currentIndex !== -1 && currentIndex > rangeWithDots.length / 2) {
        // Current is in second half, remove one item from start side
        rangeWithDots.splice(2, 1);
      } else {
        // Current is in first half, remove one item from end side
        rangeWithDots.splice(-3, 1);
      }
    }

    return rangeWithDots;
  }, [current, totalPages]);

  return (
    <ul className="flex flex-row flex-wrap items-center gap-1 justify-center mt-[15px]">
      <li className={clsx(current === 0 && 'opacity-20 pointer-events-none')}>
        <div
          className="cursor-pointer inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 h-10 px-4 py-2 gap-1 ps-2.5 text-gray-400 hover:text-white border-[#1F1F1F] hover:bg-forth"
          aria-label={t('previous_page', 'Previous page')}
          onClick={() => setPage(current - 1)}
        >
          <ChevronLeftIcon className="lucide lucide-chevron-left h-4 w-4" />
          <span className="phone:hidden">{t('previous', 'Previous')}</span>
        </div>
      </li>
      {paginationItems.map((item, index) => (
        <li key={index}>
          {item === '...' ? (
            <span className="inline-flex items-center justify-center h-10 w-10 text-textColor select-none">
              ...
            </span>
          ) : (
            <div
              aria-current="page"
              onClick={() => setPage(item - 1)}
              className={clsx(
                'cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 border hover:bg-forth h-10 w-10 hover:text-white border-white/10',
                current === item - 1
                  ? 'bg-forth text-white!'
                  : 'text-textColor hover:text-white'
              )}
            >
              {item}
            </div>
          )}
        </li>
      ))}
      <li
        className={clsx(
          current + 1 === totalPages && 'opacity-20 pointer-events-none'
        )}
      >
        <a
          className="text-textColor hover:text-white group cursor-pointer inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 h-10 px-4 py-2 gap-1 pe-2.5 text-gray-400 border-[#1F1F1F] hover:bg-forth"
          aria-label={t('next_page', 'Next page')}
          onClick={() => setPage(current + 1)}
        >
          <span className="phone:hidden">{t('next', 'Next')}</span>
          <ChevronRightIcon className="lucide lucide-chevron-right h-4 w-4" />
        </a>
      </li>
    </ul>
  );
};
// "Choose picture" (profile, organisation, channel avatar) opens the library
// here. It rendered the box straight into the page, outside any window: the
// tile grid had no height, every tile sat under the button row and nothing
// could be picked. It opens in the same full-screen window as the composer's.
export const ShowMediaBoxModal: FC = () => {
  const { openModal } = useModals();
  const t = useT();
  useEffect(
    () =>
      listenForMediaBox((pick) => {
        openModal({
          title: t('media_library', 'Media Library'),
          askClose: false,
          closeOnEscape: true,
          fullScreen: true,
          size: 'calc(100% - 80px)',
          height: 'calc(100% - 80px)',
          children: (close) => <MediaBox setMedia={pick} closeModal={close} />,
        });
      }),
    [openModal, t]
  );
  return null;
};
const CHUNK_SIZE = 1024 * 1024;
const MAX_UPLOAD_SIZE = 1024 * 1024 * 1024; // 1 GB
// The library is where a user lands when they have nothing to post with, so
// it has to name the way out of that. Kept as its own component because the
// empty state and the header both need it.
const CreateInStudioButton: FC = () => {
  const t = useT();
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => router.push('/studio')}
      className="h-[44px] px-[14px] rounded-[8px] bg-newColColor hover:bg-forth transition-colors text-[14px] flex items-center gap-[6px] whitespace-nowrap"
    >
      <StudioIcon />
      {t('create_in_studio', 'Create in Studio')}
    </button>
  );
};

// A finished file had no way into a post from the library: the picture or
// video someone had just made could be looked at or deleted. The same address
// Studio's "Use in post" opens.
const newPostWith = (media: Media) => {
  const { id, path, alt, thumbnail, thumbnailTimestamp, credit } = media;
  return `/launches?newPostMedia=${encodeURIComponent(
    JSON.stringify([
      {
        id,
        path,
        ...(alt ? { alt } : {}),
        ...(thumbnail ? { thumbnail } : {}),
        ...(thumbnailTimestamp ? { thumbnailTimestamp } : {}),
        ...(credit ? { credit } : {}),
      },
    ])
  )}`;
};

export const MediaBox: FC<{
  setMedia: (params: { id: string; path: string }[]) => void;
  standalone?: boolean;
  type?: 'image' | 'video';
  closeModal: () => void;
}> = ({ type, standalone, setMedia, closeModal }) => {
  const router = useRouter();
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [debouncedSearch] = useDebounce(search, 300);
  const fetch = useFetch();
  const modals = useModals();
  const toaster = useToaster();
  useEffect(() => {
    setPage(0);
  }, [debouncedSearch]);
  const loadMedia = useCallback(async () => {
    const params = new URLSearchParams({ page: String(page + 1) });
    if (debouncedSearch.trim()) {
      params.set('search', debouncedSearch.trim());
    }
    // The server filters and pages the same set. Filtering here instead used to
    // empty a page of images in the video picker while the pager still counted
    // them.
    if (type) {
      params.set('type', type);
    }
    return (await fetch(`/media?${params.toString()}`)).json();
  }, [page, debouncedSearch, type]);
  const { data, mutate, isLoading } = useSWR(
    `get-media-${page}-${debouncedSearch}-${type ?? 'all'}`,
    loadMedia
  );
  // A delete that empties the last page leaves the pager past the end: step
  // back to the new last page instead of showing an empty library.
  useEffect(() => {
    if (data?.pages === undefined || page === 0) {
      return;
    }
    if (page > Math.max(0, data.pages - 1)) {
      setPage(Math.max(0, data.pages - 1));
    }
  }, [data?.pages, page]);
  const [selected, setSelected] = useState([]);
  const t = useT();
  const uploaderRef = useRef<any>(null);
  const mediaDirectory = useMediaDirectory();
  const [loading, setLoading] = useState(false);

  const allowedFileTypes =
    type == 'image'
      ? 'image/*'
      : type == 'video'
      ? 'video/mp4'
      : 'image/*,video/mp4';
  const uppy = useUppyUploader({
    allowedFileTypes,
    onUploadSuccess: async (arr) => {
      await mutate();
      if (standalone) {
        return;
      }
      setSelected((prevSelected) => {
        return [...prevSelected, ...arr];
      });
    },
    onStart: () => setLoading(true),
    onEnd: () => setLoading(false),
  });

  const addRemoveSelected = useCallback(
    (media: any) => () => {
      if (standalone) {
        return;
      }
      const exists = selected.find((p: any) => p.id === media.id);
      if (exists) {
        setSelected(selected.filter((f: any) => f.id !== media.id));
        return;
      }
      setSelected([...selected, media]);
    },
    [selected]
  );

  const addMedia = useCallback(async () => {
    if (standalone) {
      return;
    }
    setMedia(selected);
    // closeModal, not modals.closeCurrent(): the library opened by
    // showMediaBox (profile picture, bot picture) is not in the modal stack
    // and stayed open after a choice. For the modal
    // callers it is the same close.
    closeModal();
  }, [selected, closeModal]);

  const addToUpload = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files || []);
      // The same file chosen again (after a refusal, a cancel or a delete)
      // fired no change event, so "Upload" did nothing.
      e.target.value = '';
      const totalSize = files.reduce((acc, file) => acc + file.size, 0);

      if (totalSize > MAX_UPLOAD_SIZE) {
        toaster.show(
          t(
            'upload_size_limit_exceeded',
            'Upload size limit exceeded. Maximum 1 GB per upload session.'
          ),
          'warning'
        );
        return;
      }

      setLoading(true);

      // @ts-expect-error Uppy addFiles expects UppyFile[]; we pass raw File[]
      uppy.addFiles(files);
    },
    [toaster, t]
  );

  const dragAndDrop = useCallback(
    async (event: ClipboardEvent<HTMLDivElement> | File[]) => {
      // @ts-expect-error event is a ClipboardEvent|File[] union; map is on one arm
      const clipboardItems = event.map((p) => ({
        kind: 'file',
        getAsFile: () => p,
      }));
      if (!clipboardItems) {
        return;
      }

      const files: File[] = [];
      for (const item of clipboardItems) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) {
            files.push(file);
          }
        }
      }

      const totalSize = files.reduce((acc, file) => acc + file.size, 0);

      if (totalSize > MAX_UPLOAD_SIZE) {
        toaster.show(
          t(
            'upload_size_limit_exceeded',
            'Upload size limit exceeded. Maximum 1 GB per upload session.'
          ),
          'warning'
        );
        return;
      }

      setLoading(true);

      for (const file of files) {
        uppy.addFile(file);
      }
    },
    [toaster, t]
  );

  const maximize = useCallback(
    (media: Media) => async (e: any) => {
      e.stopPropagation();
      modals.openModal({
        title: '',
        top: 10,
        children: (
          // As tall as the screen allows, and the file drawn whole inside it:
          // a portrait (9:16) video took the window's full width and ran far
          // below the screen, and a portrait picture was cropped to fill.
          <div className="w-full h-[calc(100dvh-200px)] min-h-[240px] px-[50px] pb-[20px] flex flex-col gap-[16px] items-center justify-center">
            <div className="w-full flex-1 min-h-0 flex items-center justify-center">
              {isVideoMedia(media) ? (
                <VideoFrame
                  autoplay={true}
                  controls={true}
                  url={mediaDirectory.set(media.path)}
                />
              ) : (
                <img
                  width="100%"
                  height="100%"
                  className="w-full h-full object-contain"
                  src={mediaDirectory.set(media.path)}
                  alt="media"
                />
              )}
            </div>
            {standalone && (
              <Button
                type="button"
                onClick={() => {
                  modals.closeAll();
                  router.push(newPostWith(media));
                }}
              >
                {t('create_new_post', 'Create Post')}
              </Button>
            )}
          </div>
        ),
      });
    },
    [standalone, router, t]
  );

  const deleteImage = useCallback(
    (media: Media) => async (e: any) => {
      e.stopPropagation();
      if (
        !(await deleteDialog(
          t(
            'are_you_sure_you_want_to_delete_the_image',
            'Are you sure you want to delete this file?'
          )
        ))
      ) {
        return;
      }
      try {
        const response = await fetch(`/media/${media.id}`, {
          method: 'DELETE',
        });
        if (!response.ok) {
          toaster.show(
            `${t(
              'media_delete_failed',
              'Could not delete the file'
            )}: ${await readResponseError(response)}`,
            'warning'
          );
          return;
        }
        mutate();
      } catch (e) {
        console.error('[Postra:media] delete failed', e);
        toaster.show(
          t('media_delete_failed', 'Could not delete the file'),
          'warning'
        );
      }
    },
    [mutate, toaster, t]
  );

  const btn = useMemo(() => {
    return (
      <button
        disabled={loading}
        onClick={() => uploaderRef?.current?.click()}
        className="relative cursor-pointer bg-btnSimple changeColor flex gap-[8px] h-[44px] px-[18px] justify-center items-center rounded-[8px]"
      >
        {loading ? (
          <div className="absolute left-[50%] top-[50%] translate-y-[-50%] translate-x-[-50%]">
            <div className="animate-spin h-[20px] w-[20px] border-4 border-white border-t-transparent rounded-full" />
          </div>
        ) : (
          <PlusIcon size={14} />
        )}
        <div className={loading ? 'invisible' : undefined}>{t('upload', 'Upload')}</div>
      </button>
    );
  }, [t, loading]);

  return (
    <DropFiles className="flex flex-col flex-1" onDrop={dragAndDrop}>
      <div className="flex flex-col flex-1">
        <div
          className={clsx(
            'flex items-center gap-[12px] phone:flex-wrap',
            !isLoading &&
              !data?.results?.length &&
              !debouncedSearch &&
              'hidden'
          )}
        >
          <div className="flex-1 phone:basis-full">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('search_media_by_name', 'Search by file name')}
              className="w-full h-[44px] px-[14px] rounded-[8px] bg-white/3 border border-newColColor text-[14px] outline-hidden focus:border-[#38bdf8]"
            />
          </div>
          <input
            type="file"
            ref={uploaderRef}
            onChange={addToUpload}
            accept={pickerAccept(allowedFileTypes)}
            className="hidden"
            multiple={true}
          />
          <div className="flex gap-[8px]">
            {/* The library offered upload and third-party import and nothing
                else: no way to reach the tool that makes the files. Only on
                the standalone page — inside the composer's picker modal this
                would navigate away from a half-written post. */}
            {standalone && <CreateInStudioButton />}
            {btn}
            <ThirdPartyMediaLibrary onImported={() => mutate()} />
          </div>
        </div>
        <div className="mt-[12px]">
          <MediaStorageBar version={data} />
        </div>
        <div className="w-full pointer-events-none relative mt-[5px] mb-[5px]">
          <div className="w-full h-[46px] overflow-hidden absolute left-0 bg-white/3 uppyChange">
            <Dashboard
              height={46}
              uppy={uppy}
              id={`uploader`}
              hideProgressDetails={false}
              hideUploadButton={true}
              hideRetryButton={true}
              hidePauseResumeButton={true}
              hideCancelButton={true}
              hideProgressAfterFinish={true}
              // Only the progress bar shows (the file list is hidden in global.css),
              // so drawing thumbnails was wasted work that raced with removing a
              // finished file.
              disableThumbnailGenerator={true}
            />
            <UploadCancelButton uppy={uppy} />
          </div>
          <div className="w-full h-[46px] uppyChange" />
        </div>
        <div
          className={clsx(
            'flex-1 relative',
            !isLoading &&
              !data?.results?.length &&
              'bg-newTextColor/[0.02] rounded-[12px]'
          )}
        >
          <div
            tabIndex={0}
            className={clsx(
              'absolute left-[-3px] top-[-3px] withp3 h-full overflow-x-hidden overflow-y-auto scrollbar scrollbar-thumb-newColColor scrollbar-track-newBgColorInner',
              !isLoading &&
                !data?.results?.length &&
                'flex justify-center items-center gap-[20px] flex-col'
            )}
          >
            {!isLoading && !data?.results?.length && (
              <>
                <img alt="" src="/1.webp" className="w-full max-w-[320px] h-auto" />
                <div className="text-[20px] font-semibold">
                  {debouncedSearch
                    ? t(
                        'no_media_match_search',
                        'No media matches your search'
                      )
                    : t(
                        'you_dont_have_any_media_yet',
                        "You don't have any media yet"
                      )}
                </div>
                <div className="whitespace-pre-line text-newTextColor/[0.6] text-center">
                  {/* The three routes are advice for an empty library. A search
                      that found nothing is a different situation — the files
                      may well be there under another name — so don't answer it
                      with "upload one". */}
                  {debouncedSearch
                    ? t(
                        'no_media_match_search_hint',
                        'Try a different name, or clear the search to see everything.'
                      )
                    : standalone
                    ? t(
                        'no_media_three_ways',
                        'Upload a file, drag & drop one, or create a branded graphic in Studio - templates and free stock photos are included.'
                      )
                    : `${t(
                        'select_or_upload_pictures_max_1gb',
                        'Select or upload pictures (maximum 1 GB per upload).'
                      )} \n${t(
                        'you_can_drag_drop_pictures',
                        'You can also drag & drop pictures.'
                      )}`}
                </div>
                <div className="forceChange flex gap-[8px]">
                  {standalone && <CreateInStudioButton />}
                  {btn}
                  <ThirdPartyMediaLibrary onImported={() => mutate()} />
                </div>
              </>
            )}
            {isLoading && (
              <>
                {[...new Array(16)].map((_, i) => (
                  <div
                    className={clsx(
                      'px-[3px] py-[3px] float-left rounded-[6px] cursor-pointer w8-max aspect-square'
                    )}
                    key={i}
                  >
                    <div className="w-full h-full bg-newSep rounded-[6px] animate-pulse" />
                  </div>
                ))}
              </>
            )}
            {data?.results?.map((media: any) => (
                <div
                  className={clsx(
                    'group px-[3px] py-[3px] float-left rounded-[6px] w8-max',
                    !standalone && 'cursor-pointer'
                  )}
                  key={media.id}
                >
                  <div
                    className={clsx(
                      'w-full aspect-square rounded-[6px] border-4 relative',
                      !!selected.find((p) => p.id === media.id)
                        ? 'border-[#38bdf8]'
                        : 'border-transparent'
                    )}
                  >
                    {/* When picking, the tile is one big checkbox under the
                        preview and delete buttons. It used to be a bare div:
                        the keyboard could not pick anything and a screen
                        reader heard nothing. */}
                    {!standalone && (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={!!selected.find((p) => p.id === media.id)}
                        // The caption under the tile shows the original file
                        // name; `name` is the stored one ("7YUbYjKf9w.jpg").
                        aria-label={media.originalName || media.name || t('media', 'Media')}
                        onClick={addRemoveSelected(media)}
                        className="absolute inset-0 z-10 rounded-[2px] cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-newAccent"
                      />
                    )}
                    {!!selected.find((p: any) => p.id === media.id) ? (
                      <div className="text-white flex z-101 justify-center items-center text-[14px] font-medium w-[24px] h-[24px] rounded-full bg-[#38bdf8] absolute bottom-[-10px] inset-e-[-10px]">
                        {selected.findIndex((z: any) => z.id === media.id) + 1}
                      </div>
                    ) : (
                      // 24 px around the 18 px icon (WCAG 2.5.8 target size):
                      // it sits right next to the tile's own target. Offset
                      // so the icon stays where it was.
                      <button
                        type="button"
                        aria-label={t('delete', 'Delete')}
                        onClick={deleteImage(media)}
                        className="hidden z-100 group-hover:flex group-focus-within:flex phone:flex items-center justify-center w-[24px] h-[24px] absolute top-[-8px] inset-e-[-8px]"
                      >
                        <DeleteCircleIcon className="cursor-pointer" />
                      </button>
                    )}
                    {standalone && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          router.push(newPostWith(media));
                        }}
                        // On a phone the tile is too narrow for the words
                        // beside the preview and delete buttons. Hidden by
                        // opacity, not display: it is where the keyboard
                        // enters a tile, and that brings out the others.
                        aria-label={t('create_new_post', 'Create Post')}
                        className="absolute z-100 top-[4px] inset-s-[4px] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto phone:opacity-100 phone:pointer-events-auto flex items-center justify-center gap-[4px] px-[8px] py-[5px] phone:p-0 phone:w-[24px] phone:h-[24px] rounded-[4px] bg-[#38bdf8] text-[#0a0e1a] text-[11px] font-semibold whitespace-nowrap hover:bg-[#7dd3fc] transition-colors"
                      >
                        <PlusIcon size={12} />
                        <span className="phone:hidden">
                          {t('create_new_post', 'Create Post')}
                        </span>
                      </button>
                    )}
                    {/* /studio?mediaId= already loads a library file onto the
                        canvas; the library just never linked to it. Images
                        only — Studio's graphic editor cannot open an mp4. */}
                    {standalone && !isVideoMedia(media) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          router.push(`/studio?mediaId=${media.id}`);
                        }}
                        className="absolute z-100 bottom-[4px] left-[4px] hidden group-hover:flex group-focus-within:flex items-center gap-[4px] px-[6px] py-[3px] rounded-[4px] bg-black/70 text-white text-[10px] hover:bg-black/90 transition-colors"
                      >
                        <StudioIcon size={11} />
                        {t('edit_in_studio', 'Edit in Studio')}
                      </button>
                    )}
                    {standalone && !isVideoMedia(media) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          router.push(`/studio?mode=photo&mediaId=${media.id}`);
                        }}
                        className="absolute z-100 bottom-[4px] right-[4px] hidden group-hover:flex group-focus-within:flex items-center gap-[4px] px-[6px] py-[3px] rounded-[4px] bg-black/70 text-white text-[10px] hover:bg-black/90 transition-colors"
                      >
                        {t('retouch_in_studio', 'Retouch')}
                      </button>
                    )}
                    <div className="w-full h-full rounded-[6px] overflow-hidden relative">
                      {/* In the library the preview sits in the middle. When
                          picking, the middle of the tile is where people click
                          to pick, and it opened the preview instead: there it
                          moves to the top corner. */}
                      <div
                        className={clsx(
                          'absolute z-20',
                          standalone
                            ? 'left-[50%] top-[50%] translate-x-[-50%] translate-y-[-50%]'
                            : 'top-[4px] inset-s-[4px]'
                        )}
                      >
                        <button
                          type="button"
                          aria-label={t('preview', 'Preview')}
                          onClick={maximize(media)}
                          className={clsx(
                            'cursor-pointer p-[4px] bg-black/40 hidden group-hover:block group-focus-within:block phone:block transition-all',
                            standalone && 'hover:scale-150'
                          )}
                        >
                          <svg
                            width={standalone ? 30 : 18}
                            height={standalone ? 30 : 18}
                            viewBox="0 0 14 14"
                            fill="none"
                            xmlns="http://www.w3.org/2000/svg"
                          >
                            <path
                              d="M2 9H0V14H5V12H2V9ZM0 5H2V2H5V0H0V5ZM12 12H9V14H14V9H12V12ZM9 0V2H12V5H14V0H9Z"
                              fill="#F1F5F9"
                            />
                          </svg>
                        </button>
                      </div>
                      {isVideoMedia(media) ? (
                        <VideoFrame
                          url={mediaDirectory.set(media.path)}
                          poster={media.thumbnail || media.poster}
                        />
                      ) : (
                        <img
                          width="100%"
                          height="100%"
                          className="w-full h-full object-cover"
                          src={mediaDirectory.set(media.path)}
                          alt="media"
                        />
                      )}
                    </div>
                  </div>
                  {/* Filename as a clean caption under the tile (was white text
                      overlaid on the media — unreadable on light frames). */}
                  <div
                    className="mt-[5px] px-[2px] text-[11px] leading-tight text-textColor/60 truncate phone:hidden"
                    title={media.originalName}
                  >
                    {media.originalName}
                  </div>
                </div>
              ))}
          </div>
        </div>
        {(data?.pages || 0) > 1 && (
          <Pagination
            current={page}
            totalPages={data?.pages}
            setPage={setPage}
          />
        )}
        {!standalone && (
          <div className="flex justify-end mt-[32px] gap-[8px]">
            <button
              onClick={() => closeModal()}
              className="cursor-pointer h-[52px] px-[20px] items-center justify-center border border-newTextColor/10 flex rounded-[10px]"
            >
              {t('cancel', 'Cancel')}
            </button>
            {!isLoading && !!data?.results?.length && (
              <button
                onClick={standalone ? () => {} : addMedia}
                disabled={selected.length === 0}
                className="cursor-pointer text-white disabled:opacity-80 disabled:cursor-not-allowed h-[52px] px-[20px] items-center justify-center bg-[#38bdf8] flex rounded-[10px]"
              >
                {t('add_selected_media', 'Add selected media')}
              </button>
            )}
          </div>
        )}
      </div>
    </DropFiles>
  );
};
// What a corner button does, shown at once on hover or focus: the browser's
// own title tooltip came after a pause, and the round icons alone said nothing.
// The large picture shown while a tile is hovered or focused. It opened
// above the tile inside the editor's scroll area, so with the editor scrolled
// its top was cut off. It is drawn over the page now, at the
// tile's place on screen: above the tile, or below it when there is no room
// above. Rendered inside the tile; it listens to that tile.
const PREVIEW_SIZE = 274; // 260 px picture + 6 px padding + 1 px border, each side
const TilePreview: FC<{ children: React.ReactNode }> = ({ children }) => {
  const anchor = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    const tile = anchor.current?.parentElement;
    if (!tile) return;
    // Open = shown; a scroll moves the tile and the picture follows it
    // while open.
    let open = false;
    const show = () => {
      const r = tile.getBoundingClientRect();
      const gap = 10;
      const above = r.top - gap - PREVIEW_SIZE;
      const top =
        above >= 8 ? above : Math.min(r.bottom + gap, window.innerHeight - PREVIEW_SIZE - 8);
      const rtl = getComputedStyle(tile).direction === 'rtl';
      const start = rtl ? r.right - PREVIEW_SIZE : r.left;
      const left = Math.max(8, Math.min(start, window.innerWidth - PREVIEW_SIZE - 8));
      open = true;
      setPlace({ top, left });
    };
    const hide = (e: Event) => {
      if (e.type === 'focusout') {
        // focus moving between the tile's own buttons, or the pointer still
        // over the tile, keeps it open
        const next = (e as FocusEvent).relatedTarget as Node | null;
        if ((next && tile.contains(next)) || tile.matches(':hover')) return;
      } else if (tile.contains(document.activeElement)) {
        // the pointer left, but a button of the tile has the focus
        return;
      }
      open = false;
      setPlace(null);
    };
    const follow = () => open && show();
    tile.addEventListener('mouseenter', show);
    tile.addEventListener('focusin', show);
    tile.addEventListener('mouseleave', hide);
    tile.addEventListener('focusout', hide);
    window.addEventListener('scroll', follow, true);
    return () => {
      tile.removeEventListener('mouseenter', show);
      tile.removeEventListener('focusin', show);
      tile.removeEventListener('mouseleave', hide);
      tile.removeEventListener('focusout', hide);
      window.removeEventListener('scroll', follow, true);
    };
  }, []);

  return (
    <>
      <span ref={anchor} hidden />
      {place &&
        createPortal(
          <div
            aria-hidden="true"
            style={{ top: place.top, left: place.left }}
            className="pointer-events-none fixed z-1000 rounded-[12px] border border-white/15 bg-[#0b1222] p-[6px] shadow-[0_20px_50px_rgba(2,6,23,0.6)]"
          >
            {children}
          </div>,
          document.body
        )}
    </>
  );
};

const TileHint: FC<{ text: string }> = ({ text }) => (
  <span
    aria-hidden="true"
    className="pointer-events-none absolute top-[calc(100%+6px)] inset-s-1/2 -translate-x-1/2 z-310 hidden group-hover/btn:block group-focus-visible/btn:block whitespace-nowrap rounded-[6px] bg-[#0b1222] border border-white/15 px-[8px] py-[4px] text-[12px] font-medium text-white shadow-lg"
  >
    {text}
  </span>
);

export const MultiMediaComponent: FC<{
  label: string;
  description: string;
  mediaNotAvailable?: boolean;
  // A picker for pictures only (the pictures an AI video is made from): no
  // AI Video in its toolbar.
  imagesOnly?: boolean;
  dummy: boolean;
  allData: {
    content: string;
    id?: string;
    image?: Array<{
      id: string;
      path: string;
    }>;
  }[];
  value?: Array<{
    path: string;
    id: string;
  }>;
  text: string;
  name: string;
  error?: any;
  onOpen?: () => void;
  onClose?: () => void;
  toolBar?: React.ReactNode;
  information?: React.ReactNode;
  onChange: (event: {
    target: {
      name: string;
      value?: Array<{
        id: string;
        path: string;
        alt?: string;
        thumbnail?: string;
        thumbnailTimestamp?: number;
      }>;
    };
  }) => void;
}> = (props) => {
  const {
    name,
    error,
    text,
    onChange,
    value,
    allData,
    dummy,
    imagesOnly,
    toolBar,
    information,
    mediaNotAvailable,
  } = props;
  const user = useUser();
  const modals = useModals();
  const t = useT();
  // The only things behind the tile's middle button: alt text, and for a
  // video its thumbnail too. "Media Settings" named neither.
  const altLabel = (media: { path?: string } & Record<string, any>) =>
    isVideoMedia(media)
      ? t('alt_text_and_thumbnail', 'Alt text and thumbnail')
      : t('alt_text_title', 'Alt text');
  useEffect(() => {
    if (value) {
      setCurrentMedia(value);
    }
  }, [value]);

  // `value` (the media list) is optional and undefined for an item with no
  // media yet. Default to [] so currentMedia stays an array — the unguarded
  // currentMedia.map in render crashed the composer on paste (Ctrl+V image).
  const [currentMedia, setCurrentMedia] = useState(value ?? []);
  const mediaDirectory = useMediaDirectory();
  const changeMedia = useCallback(
    (
      m:
        | {
            path: string;
            id: string;
          }
        | {
            path: string;
            id: string;
          }[]
    ) => {
      const mediaArray = Array.isArray(m) ? m : [m];
      const newMedia = [...(currentMedia || []), ...mediaArray];
      setCurrentMedia(newMedia);
      onChange({
        target: {
          name,
          value: newMedia,
        },
      });
    },
    [currentMedia]
  );
  const showModal = useCallback(() => {
    modals.openModal({
      title: t('media_library', 'Media Library'),
      askClose: false,
      closeOnEscape: true,
      fullScreen: true,
      size: 'calc(100% - 80px)',
      height: 'calc(100% - 80px)',
      children: (close) => (
        <MediaBox setMedia={changeMedia} closeModal={close} />
      ),
    });
  }, [changeMedia, t]);

  const clearMedia = useCallback(
    (topIndex: number) => () => {
      const newMedia = currentMedia?.filter((f, index) => index !== topIndex);
      setCurrentMedia(newMedia);
      onChange({
        target: {
          name,
          value: newMedia,
        },
      });
    },
    [currentMedia]
  );

  const openStudio = useCallback(() => {
    if (!dummy) {
      modals.openModal({
        askClose: false,
        // Studio is a whole workspace: Escape is "deselect" there (the
        // shortcut sheet says so), and a drag that ends off the canvas lands
        // on the backdrop. Both closed Studio without a word. It
        // closes with its own button.
        closeOnEscape: false,
        closeOnClickOutside: false,
        title: t('studio_title', 'Studio'),
        size: '80%',
        height: 'min(92vh, 900px)',
        children: (close) => (
          <StudioWorkspace setMedia={changeMedia} closeModal={close} />
        ),
      });
    }
  }, [changeMedia, t]);


  return (
    <>
      <div className="b1 flex flex-col gap-[8px] rounded-bl-[8px] select-none w-full">
        <div className="flex gap-[10px] px-[12px]">
          {/* An empty attachment strip is the moment a user needs to be told
              the two free ways to fill it. Without this the area is silent and
              the only visible verb is "Insert Media", which implies they must
              already own a file. */}
          {!dummy && !mediaNotAvailable && !currentMedia?.length && (
            <div
              onClick={openStudio}
              className="cursor-pointer py-[6px] text-[11px] text-textColor/50 hover:text-textColor transition-colors phone:hidden"
            >
              {t(
                'studio_empty_hint',
                'No visual yet? Create one in Studio - or pick a free stock photo'
              )}{' '}
              →
            </div>
          )}
          {!!currentMedia && (
            <ReactSortable
              list={currentMedia}
              setList={(value) =>
                onChange({ target: { name: 'upload', value } })
              }
              className="flex gap-[10px] sortable-container"
              animation={200}
              swap={true}
              handle=".dragging"
            >
              {currentMedia.map((media, index) => (
                  <div key={media.id} className="group/tile cursor-pointer rounded-[6px] w-[64px] h-[64px] border-2 border-tableBorder relative flex transition-all">
                    <span
                      className="z-20 dragging absolute inset-s-[-6px] top-[-6px] cursor-move group/btn"
                      title={t('drag_to_reorder', 'Drag to reorder')}
                    >
                      <DragHandleIcon className="pe-px pb-[3px]" />
                      <TileHint text={t('drag_to_reorder', 'Drag to reorder')} />
                    </span>

                    <div className="w-full h-full relative group">
                      {/* Alt text lives behind this. It was a div that only
                          appeared on hover, so a keyboard could not reach the
                          one setting that is there for accessibility. */}
                      <button
                        type="button"
                        aria-label={altLabel(media)}
                        onClick={async () => {
                          modals.openModal({
                            title: altLabel(media),
                            children: (close) => (
                              <MediaComponentInner
                                media={media as any}
                                onClose={close}
                                onSelect={(value: any) => {
                                  onChange({
                                    target: {
                                      name: 'upload',
                                      value: currentMedia.map((p) => {
                                        if (p.id === media.id) {
                                          return {
                                            ...p,
                                            ...value,
                                          };
                                        }
                                        return p;
                                      }),
                                    },
                                  });
                                }}
                              />
                            ),
                          });
                        }}
                        className="absolute top-[50%] left-[50%] translate-x-[-50%] translate-y-[-50%] bg-black/80 rounded-[8px] px-[6px] py-[2px] text-[11px] font-bold tracking-wide text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity z-9 group/btn"
                      >
                        {/* "ALT" says what is behind it; a cog said nothing. */}
                        {t('alt_chip', 'ALT')}
                        <TileHint text={altLabel(media)} />
                      </button>
                      {isVideoMedia(media) ? (
                        <VideoFrame url={mediaDirectory.set(media?.path)} />
                      ) : (
                        <img
                          alt=""
                          className="w-full h-full object-cover rounded-[4px]"
                          src={mediaDirectory.set(media?.path)}
                        />
                      )}
                    </div>

                    {!dummy && media?.path && !isVideoMedia(media) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          modals.openModal({
                            askClose: false,
                            closeOnEscape: false,
                            closeOnClickOutside: false,
                            title: t('design_media_edit', 'Edit design'),
                            size: '80%',
                            height: 'min(92vh, 900px)',
                            children: (close) => (
                              <PostDesignEditor
                                loadMediaId={media.id}
                                loadMediaPath={media.path}
                                setMedia={(replacements) => {
                                  if (!replacements?.length) return;
                                  const repl = replacements[0];
                                  onChange({
                                    target: {
                                      name: 'upload',
                                      value: currentMedia.map((p) =>
                                        p.id === media.id
                                          ? {
                                              ...p,
                                              id: repl.id,
                                              path: repl.path,
                                              // the new file's credit, or the one the
                                              // replaced photo carried (an Unsplash
                                              // photo edited or retouched)
                                              credit:
                                                (repl as { credit?: string | null }).credit ||
                                                (p as { credit?: string | null }).credit ||
                                                null,
                                            }
                                          : p
                                      ),
                                    },
                                  });
                                }}
                                closeModal={close}
                              />
                            ),
                          });
                        }}
                        className="absolute inset-e-[-6px] bottom-[-6px] z-20 w-[20px] h-[20px] rounded-full bg-newAccent text-[#06222e] text-[11px] flex items-center justify-center hover:bg-forth group/btn"
                        aria-label={t('design_media_edit_hint', 'Edit design - open in Studio')}
                      >
                        ✏
                        <TileHint text={t('design_media_edit_hint', 'Edit design - open in Studio')} />
                      </button>
                    )}

                    {!dummy && media?.path && !isVideoMedia(media) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          modals.openModal({
                            askClose: false,
                            closeOnEscape: false,
                            closeOnClickOutside: false,
                            title: t('retouch_title', 'Photo retouch'),
                            size: '80%',
                            height: 'min(92vh, 900px)',
                            children: (close) => (
                              <StudioWorkspace
                                initialMode="photo"
                                initialPhotos={[{ id: media.id, path: media.path }]}
                                setMedia={(replacements) => {
                                  if (!replacements?.length) return;
                                  const repl = replacements[0];
                                  onChange({
                                    target: {
                                      name: 'upload',
                                      value: currentMedia.map((p) =>
                                        p.id === media.id
                                          ? {
                                              ...p,
                                              id: repl.id,
                                              path: repl.path,
                                              // the new file's credit, or the one the
                                              // replaced photo carried (an Unsplash
                                              // photo edited or retouched)
                                              credit:
                                                (repl as { credit?: string | null }).credit ||
                                                (p as { credit?: string | null }).credit ||
                                                null,
                                            }
                                          : p
                                      ),
                                    },
                                  });
                                }}
                                closeModal={close}
                              />
                            ),
                          });
                        }}
                        className="absolute inset-s-[-6px] bottom-[-6px] z-20 w-[20px] h-[20px] rounded-full bg-newAccent text-[#06222e] text-[11px] flex items-center justify-center hover:bg-forth group/btn"
                        aria-label={t('retouch_media_hint', 'Retouch photo - open in Studio')}
                      >
                        ✦
                        <TileHint text={t('retouch_media_hint', 'Retouch photo - open in Studio')} />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={clearMedia(index)}
                      aria-label={t('remove_from_post', 'Remove from post')}
                      className="absolute inset-e-[-6px] top-[-6px] z-20 rounded-full bg-white group/btn"
                    >
                      <CloseCircleIcon />
                      <TileHint text={t('remove_from_post', 'Remove from post')} />
                    </button>
                    {/* At 40 px nobody could tell what the picture was:
                        hovering or focusing the tile shows it large.
                        Last in the tile, after the thumbnail. */}
                    <TilePreview>
                      {isVideoMedia(media) ? (
                        <div className="w-[260px] h-[260px] [&_video]:w-full [&_video]:h-full [&_video]:object-contain">
                          <VideoFrame url={mediaDirectory.set(media?.path)} />
                        </div>
                      ) : (
                        // A background, not a second <img>: the post still
                        // holds one picture element per attached file.
                        <div
                          data-preview="large"
                          className="w-[260px] h-[260px] rounded-[8px] bg-center bg-no-repeat bg-contain"
                          style={{
                            backgroundImage: `url("${mediaDirectory.set(media?.path)}")`,
                          }}
                        />
                      )}
                    </TilePreview>
                  </div>
              ))}
            </ReactSortable>
          )}
        </div>
        {/* Wraps: media buttons, toolbar and the character counter in one
            row were wider than a 390 px phone and pushed the editor 13 px
            off screen once a channel was picked. */}
        <div className="flex flex-wrap gap-x-[8px] px-[12px] border-t border-newColColor w-full b1 text-textColor">
          {!mediaNotAvailable && (
            <div className="flex py-[10px] b2 items-center gap-[4px]">
              {/* Studio goes first: "make one" is the step before "attach one",
                  and the label stays visible at every width. It used to sit
                  last in the row wearing Polotno's icon with the label hidden
                  below 1560px, which is a good way to own a feature nobody
                  finds. Hidden in dummy previews, where clicking does nothing. */}
              {/* Buttons, not clickable divs: the keyboard never reached them,
                  and with the labels hidden on narrower screens a screen
                  reader had no name for them either. */}
              {!dummy && (
                <button
                  type="button"
                  onClick={openStudio}
                  aria-label={t('studio', 'Studio')}
                  className="cursor-pointer h-[30px] rounded-[6px] justify-center items-center flex bg-newColColor px-[8px] hover:bg-forth transition-colors phone:hidden"
                  title={t(
                    'studio_hint',
                    'Create graphics and video clips - straight into your post'
                  )}
                >
                  <div className="flex gap-[5px] items-center">
                    <div>
                      <StudioIcon />
                    </div>
                    <div className="text-[10px] font-semibold block">
                      {t('studio', 'Studio')}
                    </div>
                  </div>
                </button>
              )}
              <button
                type="button"
                onClick={showModal}
                aria-label={t('insert_media', 'Insert Media')}
                className="cursor-pointer h-[30px] rounded-[6px] justify-center items-center flex bg-newColColor px-[8px]"
              >
                <div className="flex gap-[8px] items-center">
                  <div>
                    <InsertMediaIcon />
                  </div>
                  <div className="text-[10px] font-semibold maxMedia:hidden block">
                    {t('insert_media', 'Insert Media')}
                  </div>
                </div>
              </button>
              {/* The Studio button above is phone:hidden — say why instead of
                  hiding the feature without a trace. */}
              <div className="hidden phone:flex items-center text-[10px] text-textColor/50">
                {t('studio_desktop_hint', '🎨 Studio is available on desktop')}
              </div>

              <ThirdPartyMedia allData={allData} onChange={changeMedia} />

              {!!user?.tier?.ai && (
                <>
                  <AiImage value={text} onChange={changeMedia} />
                  {!imagesOnly && (
                    <div className="phone:hidden flex">
                      <AiVideo value={text} onChange={changeMedia} />
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          {!!toolBar && (
            <div className="flex py-[10px] b2 items-center gap-[4px]">
              {toolBar}
            </div>
          )}
          {information && (
            <div className="flex-1 justify-end flex py-[10px] b2 items-center gap-[4px]">
              {information}
            </div>
          )}
        </div>
      </div>
      <div role="alert" className="text-[12px] text-red-400">
        {error}
      </div>
    </>
  );
};
export const MediaComponent: FC<{
  label: string;
  description: string;
  value?: {
    path: string;
    id: string;
  };
  name: string;
  onChange: (event: {
    target: {
      name: string;
      value?: {
        id: string;
        path: string;
      };
    };
  }) => void;
  type?: 'image' | 'video';
  width?: number;
  height?: number;
}> = (props) => {
  const t = useT();
  const toaster = useToaster();

  const { name, type, label, description, onChange, value, width, height } =
    props;
  const { getValues } = useSettings();
  const user = useUser();
  useEffect(() => {
    const settings = getValues()[props.name];
    if (settings) {
      setCurrentMedia(settings);
    }
  }, []);
  // MediaComponent holds a SINGLE media object (value?: {path,id}), accessed as
  // currentMedia.path — not an array, so no [] default here (that broke the type).
  const [currentMedia, setCurrentMedia] = useState(value);
  const modals = useModals();
  const mediaDirectory = useMediaDirectory();

  const showDesignModal = useCallback(() => {
    modals.openModal({
      title: t('media_editor', 'Media Editor'),
      askClose: false,
      closeOnEscape: true,
      size: '80%',
      height: '750px',
      children: (close) => (
        <PostDesignEditor
          width={width}
          height={height}
          setMedia={changeMedia}
          closeModal={close}
        />
      ),
    });
  }, [t]);
  const changeMedia = useCallback((m: { path: string; id: string }[]) => {
    setCurrentMedia(m[0]);
    // This field holds one picture, but Studio can hand back a whole carousel.
    // The other slides are saved in the library; say so, instead of appearing
    // to throw four of five designs away.
    if (m.length > 1) {
      toaster.show(
        t(
          'carousel_first_slide_used',
          'Slide 1 was added here. The other slides are saved in your media library.'
        ),
        'success'
      );
    }
    onChange({
      target: {
        name,
        value: m[0],
      },
    });
  }, []);
  const showModal = useCallback(() => {
    modals.openModal({
      title: t('media_library', 'Media Library'),
      askClose: false,
      closeOnEscape: true,
      fullScreen: true,
      size: 'calc(100% - 80px)',
      height: 'calc(100% - 80px)',
      children: (close) => (
        <MediaBox setMedia={changeMedia} closeModal={close} type={type} />
      ),
    });
  }, [t]);
  const clearMedia = useCallback(() => {
    setCurrentMedia(undefined);
    onChange({
      target: {
        name,
        value: undefined,
      },
    });
  }, [value]);
  return (
    <div className="flex flex-col gap-[8px]">
      <div className="text-[14px]">{label}</div>
      <div className="text-[12px]">{description}</div>
      {!!currentMedia && (
        <div className="my-[20px] cursor-pointer w-[200px] h-[200px] border-2 border-tableBorder">
          <img
            alt=""
            className="w-full h-full object-cover"
            src={currentMedia.path}
            onClick={() => window.open(mediaDirectory.set(currentMedia.path))}
          />
        </div>
      )}
      <div className="flex gap-[5px]">
        <Button onClick={showModal}>{t('select', 'Select')}</Button>
        <Button onClick={showDesignModal} className="!bg-customColor45">
          {t('editor', 'Editor')}
        </Button>
        <Button secondary={true} onClick={clearMedia}>
          {t('clear', 'Clear')}
        </Button>
      </div>
    </div>
  );
};
