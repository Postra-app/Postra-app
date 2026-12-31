'use client';

import { FC, useCallback, useEffect, useRef, useState } from 'react';
import { uploadSignal } from '@gitroom/frontend/components/video-studio/upload-deadline';
import { useRouter } from 'next/navigation';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useMediaDirectory } from '@gitroom/react/helpers/use.media.directory';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/frontend/components/ui/button';
import {
  StudioIcon,
  StudioIconName,
} from '@gitroom/frontend/components/studio/studio-icons';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { VideoTrimmer } from './video-trimmer';
import { VideoMultiFormat } from './video-multi-format';
import { VideoCaptions } from './video-captions';
import { VideoStock } from './video-stock';
import { VideoTextOverlay } from './video-text-overlay';
import { VideoSlideshow } from './video-slideshow';
import { VideoJoin } from '@gitroom/frontend/components/video-studio/video-join';
import { VideoLibraryPicker, LibraryMedia } from './video-library-picker';
import {
  fetchLibraryVideoAsFile,
  VideoTooLargeError,
  assertVideoSize,
} from './load-library-media';
import { ensureMp4, isMp4 } from './mp4-source';
import { UnsupportedCodecError } from './compositor-pipeline';
import { deliveryTarget } from './delivery-target';
import { mediaTypeFromPath } from '@gitroom/helpers/utils/media.type';
import {
  startStudioAction,
  studioFailed,
  studioToolOpened,
} from '@gitroom/frontend/components/studio/studio-action';



interface VideoStudioProps {
  setMedia: (params: { id: string; path: string }[]) => void;
  closeModal: () => void;
  /** 'composer' delivers output into the open post; 'studio' (standalone
   *  /studio, where setMedia is a no-op) carries it into a fresh post on
   *  /launches — the same newPostMedia bridge the graphics editor uses. */
  mode?: 'composer' | 'studio';
  /** Bumped by the host when the user re-clicks the Video tab — show the
   *  goal-picker start screen again (state and clip stay untouched). */
  showGoalsSignal?: number;
}

type Tab = 'trim' | 'formats' | 'captions' | 'stock' | 'text' | 'slideshow' | 'join';

/** Why an upload produced no media row — each reason gets its own message. */
type UploadFailure = 'too_large' | 'rejected' | 'network';
/**
 * Deliberately a plain record rather than a discriminated union: this repo
 * compiles with `strictNullChecks: false` (tsconfig.base.json), and that turns
 * off narrowing on a boolean discriminant — `if (!result.ok)` would still see
 * the success member and refuse to read `reason`.
 */
type UploadResult = {
  media: { id: string; path: string } | null;
  reason: UploadFailure | null;
};

const hasWebCodecs = () =>
  typeof window !== 'undefined' &&
  typeof (window as unknown as { VideoEncoder?: unknown }).VideoEncoder !==
    'undefined';

export const VideoStudio: FC<VideoStudioProps> = ({
  setMedia,
  closeModal,
  mode = 'composer',
  showGoalsSignal = 0,
}) => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const router = useRouter();
  const mediaDirectory = useMediaDirectory();

  // Every export path funnels through here. In the composer the media lands
  // in the open post; standalone /studio has no post to attach to, so carry
  // it into a fresh post on /launches instead of dead-ending at Download.
  /**
   * What standalone Studio produced, waiting for the user to say where it goes.
   *
   * Every output used to navigate straight to the calendar the moment it was
   * ready — no preview, no choice, and no way back to the clip you were still
   * working on. On an organisation with no channels connected that landed you
   * on an empty calendar whose only response is "Add channel", with the file
   * apparently gone. It is already saved to the library by this point, so the
   * honest options are "use it now" or "carry on".
   */
  const [delivered, setDelivered] = useState<
    { id: string; path: string }[] | null
  >(null);

  const deliver = useCallback(
    (uploaded: { id: string; path: string }[], startedOn?: Tab) => {
      if (deliveryTarget(mode, tabRef.current, startedOn) === 'bar') {
        setDelivered(uploaded);
        return;
      }
      setMedia(uploaded);
      closeModal();
    },
    [mode, setMedia, closeModal]
  );

  const useDeliveredInPost = useCallback(() => {
    if (!delivered) return;
    router.push(
      `/launches?newPostMedia=${encodeURIComponent(JSON.stringify(delivered))}`
    );
  }, [delivered, router]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** In-flight upload, shared so a double click can't start a second one. */
  const uploadPromiseRef = useRef<{
    source: Blob;
    run: Promise<{ id: string; path: string } | null>;
  } | null>(null);
  const user = useUser();
  const orgIdRef = useRef('default');
  orgIdRef.current = user?.orgId || 'default';

  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<File | null>(null);
  const [trimmedBlob, setTrimmedBlob] = useState<Blob | null>(null);
  const [uploadedMedia, setUploadedMedia] = useState<{ id: string; path: string } | null>(null);
  const [tab, setTab] = useState<Tab>('trim');
  const [isUploading, setIsUploading] = useState(false);
  // Remuxing a MOV/WebM source into MP4 before upload takes long enough on a
  // phone-sized clip to need its own line in the status bar.
  const [isConverting, setIsConverting] = useState(false);
  const [browserSupported, setBrowserSupported] = useState(true);
  const [showLibrary, setShowLibrary] = useState(false);
  const [isImportingLibrary, setIsImportingLibrary] = useState(false);
  // Goal-based start screen: tools are tabs, but users think in outcomes
  // ("photos → Reels"), so the content area opens on goals until one is
  // picked (or a tab is clicked directly). The goals button in the header brings it back.
  const [showGoals, setShowGoals] = useState(true);
  // A goal that needs a clip first (captions, formats) is parked here until the file
  // the user just picked lands in state.
  const [pendingGoal, setPendingGoal] = useState<Tab | null>(null);
  const [lastGoal, setLastGoal] = useState<Tab | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('postra:video-last-goal');
      if (saved) setLastGoal(saved as Tab);
    } catch {
      // private mode — no memory of the last goal, nothing breaks
    }
  }, []);

  useEffect(() => {
    if (!hasWebCodecs()) {
      setBrowserSupported(false);
    }
  }, []);

  useEffect(() => {
    if (showGoalsSignal > 0) setShowGoals(true);
  }, [showGoalsSignal]);

  useEffect(() => {
    studioToolOpened(showGoals ? 'video' : `video.${tab}`);
  }, [showGoals, tab]);

  fileRef.current = file;

  // The clip every tab works on. An upload that finishes after the user
  // loaded another clip must not become that clip's library id:
  // captions transcribed clip A while preview and render used B. And a tab's
  // results (subtitles, burned-in captions, exported formats) belong to one
  // clip, so the tabs start over when it changes.
  const source: Blob | null = trimmedBlob ?? file;
  const sourceRef = useRef<Blob | null>(source);
  sourceRef.current = source;
  const sourceKeys = useRef({ seen: new WeakMap<Blob, number>(), next: 1 });
  const sourceKey = (() => {
    if (!source) return 0;
    const keys = sourceKeys.current;
    if (!keys.seen.has(source)) keys.seen.set(source, keys.next++);
    return keys.seen.get(source)!;
  })();

  // The restore below runs across two awaits; these mirrors let it ask "is the
  // user still waiting for this clip, or did they walk off and start something
  // else?" without re-running the effect.
  const showGoalsRef = useRef(showGoals);
  showGoalsRef.current = showGoals;
  const tabRef = useRef(tab);
  tabRef.current = tab;

  // Every tab the user has opened stays mounted from then on.
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set<Tab>([tab]));
  useEffect(() => {
    setVisited((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)));
  }, [tab]);
  /** Tabs that edit the one shared source clip (the others bring their own;
   *  Text starts from the shared clip when there is one). */
  const SHARED_CLIP_TABS: Tab[] = ['trim', 'formats', 'captions'];
  const wantsSharedClip = () =>
    showGoalsRef.current || SHARED_CLIP_TABS.includes(tabRef.current);

  // Remember the last library-backed clip (per org) so leaving the page and
  // coming back doesn't lose the session. A from-disk file that was never
  // uploaded can't survive a page unload — it gets covered the moment any
  // action uploads it (save to library, captions, use in post).
  const videoDraftKey = () => `postra:video-draft:${orgIdRef.current}`;
  useEffect(() => {
    if (!uploadedMedia) return;
    try {
      window.localStorage.setItem(videoDraftKey(), JSON.stringify(uploadedMedia));
    } catch {
      // private mode / quota — persistence is best-effort
    }
  }, [uploadedMedia]);
  // The saved clip has to go as soon as the user moves on from it: left in
  // place, Studio kept bringing the old video back on every visit, and there
  // was no way to get rid of it.
  const forgetDraft = () => {
    try {
      window.localStorage.removeItem(videoDraftKey());
    } catch {
      // private mode - nothing was saved
    }
  };

  // Coming back to Studio should show the clip you were editing, not an empty
  // "choose a file" screen. Restore once per mount, only if the user hasn't
  // loaded anything themselves — the download takes seconds, so re-check
  // after every await and keep a visible "restoring" state the whole time.
  const restoreAttemptedRef = useRef(false);
  // Bumped by every clip the user chooses or removes. A restore that started
  // before that is stale: "is a file open?" alone let a clip removed during
  // the download come back once it finished.
  const clipChoiceRef = useRef(0);
  const [restoringClip, setRestoringClip] = useState(false);
  useEffect(() => {
    if (!user || restoreAttemptedRef.current) return;
    restoreAttemptedRef.current = true;
    let draft: { id?: string } | null = null;
    try {
      draft = JSON.parse(window.localStorage.getItem(videoDraftKey()) || 'null');
    } catch {
      return;
    }
    if (!draft?.id) return;
    // A browser without WebCodecs gets the "not supported" panel anyway, so
    // downloading up to 200 MB of clip it cannot edit only cost the user
    // their data plan.
    if (!hasWebCodecs()) return;
    const choice = clipChoiceRef.current;
    const overtaken = () => !!fileRef.current || clipChoiceRef.current !== choice;
    (async () => {
      setRestoringClip(true);
      try {
        const media = await (await fetch(`/media/${draft.id}`)).json();
        if (!media?.path) throw new Error('deleted');
        if (overtaken()) return;
        // Don't spend a 200 MB download on someone who opened Studio to build a
        // slideshow or browse stock — those tabs never touch the shared clip.
        if (!wantsSharedClip()) return;
        const loaded = await fetchLibraryVideoAsFile(mediaDirectory.set(media.path));
        if (overtaken()) return; // the user chose or removed a clip meanwhile
        if (!wantsSharedClip()) return;
        setFile(loaded);
        setTrimmedBlob(null);
        setUploadedMedia({ id: draft.id!, path: media.path });
        // Taking over the screen is only welcome while the user is still on the
        // goal picker. Doing it after they picked "Photos → video" unmounted
        // that tab and threw away the photos they had already added.
        if (showGoalsRef.current) {
          setTab('trim');
          setShowGoals(false);
        }
        toaster.show(t('video_clip_restored', 'Restored the clip from your last session.'), 'success');
      } catch {
        // The clip was deleted from the library (or is too big) — forget it.
        try {
          window.localStorage.removeItem(videoDraftKey());
        } catch {
          // private mode — nothing to clear
        }
      } finally {
        setRestoringClip(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    // Clear the input straight away: without this, picking the SAME file again
    // after a failed step fires no change event and looks like a dead button.
    e.target.value = '';
    if (!f) return;
    // Same trap as the photo picker: a .mov or .mp4 can arrive with a generic
    // application/octet-stream, and judging on MIME alone told the user to
    // "choose a video file (MP4, WebM, MOV)" about the MOV they had just
    // chosen. Accept it by extension too and let the decoder be the judge -
    // an undecodable clip is reported properly further down the line.
    if (!f.type.startsWith('video/') && mediaTypeFromPath(f.name) !== 'video') {
      toaster.show(t('video_bad_type', 'Choose a video file (MP4, WebM, MOV).'), 'warning');
      return;
    }
    const action = startStudioAction('studio.video.load');
    try {
      assertVideoSize(f);
      action.ok();
    } catch (err) {
      action.failed(err);
      toaster.show(
        t('video_disk_too_big', 'File is too large to edit in the browser (200 MB limit).'),
        'warning'
      );
      return;
    }
    clipChoiceRef.current++;
    setFile(f);
    setTrimmedBlob(null);
    setUploadedMedia(null);
    forgetDraft();
    setTab('trim');
  };

  // "Remove clip": back to an empty Studio. The clip itself stays in the
  // media library if it was ever saved there; only the editing session ends.
  const removeClip = () => {
    clipChoiceRef.current++;
    setFile(null);
    setTrimmedBlob(null);
    setUploadedMedia(null);
    setPendingGoal(null);
    forgetDraft();
    // Text has its own clip picker, so it stays open; the tabs that need the
    // shared clip go back to the picker on Trim.
    setTab((current) => (current === 'text' ? current : 'trim'));
  };

  // A video made in Photos → video becomes the clip Trim, Text, Formats and
  // AI Captions work on. It used to stop at the result panel, so going on to
  // Trim or Text showed whatever clip was open before.
  const editResult = (blob: Blob, name: string) => {
    clipChoiceRef.current++;
    setFile(new File([blob], name, { type: blob.type || 'video/mp4' }));
    setTrimmedBlob(null);
    setUploadedMedia(null);
    setPendingGoal(null);
    forgetDraft();
    setShowLibrary(false);
    setShowGoals(false);
    setTab('trim');
    toaster.show(
      t('video_result_editing', 'Your new video is open in Trim - you can also add text to it in Text.'),
      'success'
    );
  };

  const loadFromLibrary = useCallback(
    async (media: LibraryMedia) => {
      const action = startStudioAction('studio.video.load');
      setIsImportingLibrary(true);
      try {
        const loaded = await fetchLibraryVideoAsFile(mediaDirectory.set(media.path));
        action.ok();
        clipChoiceRef.current++;
        setFile(loaded);
        setTrimmedBlob(null);
        // It already lives in the library, so remember its id/path — "Use in
        // post" and captions can then skip re-uploading the same bytes.
        setUploadedMedia({ id: media.id, path: media.path });
        setTab('trim');
        setShowLibrary(false);
        // Picking from the library can happen while the goals screen is up —
        // without this the clip loads invisibly "underneath" it.
        setShowGoals(false);
      } catch (e) {
        action.failed(e);
        toaster.show(
          e instanceof VideoTooLargeError
            ? t(
                'video_library_too_big',
                'This clip is too large to edit in the browser (200 MB limit). Use a shorter one.'
              )
            : t('video_library_load_failed', 'Failed to load the video from the library.'),
          'warning'
        );
      } finally {
        setIsImportingLibrary(false);
      }
    },
    [mediaDirectory, toaster, t]
  );

  /** Turn an upload failure into the one sentence that tells the user what to do. */
  const reportUploadFailure = useCallback(
    (reason: UploadFailure) => {
      toaster.show(
        reason === 'too_large'
          ? t(
              'video_upload_too_large',
              'The rendered clip is too big to upload. Trim it shorter, or export a smaller section, and try again.'
            )
          : reason === 'rejected'
          ? t(
              'video_upload_rejected',
              "The server didn't accept that file. Trim the clip first - that re-saves it as a standard MP4."
            )
          : t('video_upload_failed', 'Upload failed.'),
        'warning'
      );
    },
    [toaster, t]
  );

  const uploadBlob = useCallback(
    async (blob: Blob, name: string): Promise<UploadResult> => {
      const action = startStudioAction('studio.video.save');
      const formData = new FormData();
      formData.append('file', blob, name);
      // A big clip on a home connection needs more than the 120 s every
      // other request gets.
      const deadline = uploadSignal(blob.size);
      try {
        const res = await fetch('/media/upload-simple', {
          method: 'POST',
          body: formData,
          signal: deadline.signal,
        });
        // 413 comes back from the gateway as HTML, so read the status before
        // touching the body — .json() on it throws and used to surface as a
        // generic failure with no hint that the file was simply too big.
        if (!res.ok) {
          action.refused(`HTTP_${res.status}`);
          return {
            media: null,
            reason: res.status === 413 ? 'too_large' : 'rejected',
          };
        }
        const data = await res.json();
        if (data?.id && data?.path) action.ok();
        else action.failed(new Error('upload returned no media'));
        return data?.id && data?.path
          ? { media: { id: data.id, path: data.path }, reason: null }
          : { media: null, reason: 'rejected' };
      } catch (err) {
        action.failed(err);
        return { media: null, reason: 'network' };
      } finally {
        deadline.done();
      }
    },
    [fetch]
  );

  const handleTrimmedExport = useCallback(
    async (blob: Blob) => {
      setTrimmedBlob(blob);
      setUploadedMedia(null);
      // The render finishing at 100% and then going quiet read as "nothing
      // happened" — say out loud that the clip is ready and where to go next.
      toaster.show(
        t(
          'video_trimmed_ready',
          'Trimmed clip ready - save it to your library or use it in a post with the buttons below.'
        ),
        'success'
      );
    },
    [toaster, t]
  );

  // Upload whatever clip is loaded — the trimmed version if present, otherwise
  // the original source — so captions don't force a trim first. Reports its own
  // failures (with the reason), so callers only have to check for null.
  const ensureUploaded = useCallback(async (): Promise<{ id: string; path: string } | null> => {
    if (uploadedMedia) return uploadedMedia;
    const source = trimmedBlob ?? file;
    if (!source) return null;
    // Two clicks on "AI Captions" used to start two uploads and leave two rows
    // in the library; share the in-flight one instead — for the same clip.
    if (uploadPromiseRef.current?.source === source) {
      return uploadPromiseRef.current.run;
    }

    const run = (async (): Promise<{ id: string; path: string } | null> => {
      let blob = source;
      // The upload endpoint takes MP4 and nothing else, while the editor opens
      // MOV/WebM happily — remux (a container rewrite, no re-encode) so a clip
      // straight off a phone doesn't dead-end at "Upload failed".
      if (!isMp4(source)) {
        const action = startStudioAction('studio.video.convert');
        setIsConverting(true);
        try {
          blob = await ensureMp4(source);
          action.ok();
        } catch (err) {
          action.failed(err);
          toaster.show(
            err instanceof UnsupportedCodecError
              ? t(
                  'clip_codec_unsupported',
                  "This clip's video format can't be decoded by your browser (often HEVC/H.265 from a phone). Re-export it as a standard MP4 (H.264) and try again."
                )
              : t(
                  'video_convert_failed',
                  "Couldn't convert this clip to MP4. Re-export it as a standard MP4 (H.264) and try again."
                ),
            'warning'
          );
          return null;
        } finally {
          setIsConverting(false);
        }
      }

      setIsUploading(true);
      const result = await uploadBlob(blob, `clip-${Date.now()}.mp4`);
      setIsUploading(false);
      if (!result.media) {
        reportUploadFailure(result.reason ?? 'network');
        return null;
      }
      // Another clip was loaded meanwhile: this upload is not its id.
      if (sourceRef.current !== source) return null;
      setUploadedMedia(result.media);
      return result.media;
    })();

    uploadPromiseRef.current = { source, run };
    try {
      return await run;
    } finally {
      if (uploadPromiseRef.current?.run === run) uploadPromiseRef.current = null;
    }
  }, [uploadedMedia, trimmedBlob, file, uploadBlob, reportUploadFailure, toaster, t]);

  const handleSwitchToCaptions = useCallback(async () => {
    if (!uploadedMedia && !trimmedBlob && !file) {
      toaster.show(
        t('video_upload_first', 'Load a video first (From disk / From library).'),
        'warning'
      );
      return;
    }
    // A clip IS loaded, so any failure here is the upload's — and ensureUploaded
    // has already said which one. Saying "load a video first" sent users in circles.
    const m = await ensureUploaded();
    if (!m) return;
    setTab('captions');
  }, [uploadedMedia, trimmedBlob, file, ensureUploaded, toaster, t]);

  // Finish a clip-dependent goal once the picked file lands in state.
  useEffect(() => {
    if (!pendingGoal || !file) return;
    if (pendingGoal === 'captions') {
      handleSwitchToCaptions();
    } else {
      setTab(pendingGoal);
    }
    setPendingGoal(null);
  }, [file, pendingGoal, handleSwitchToCaptions]);

  const pickGoal = useCallback(
    (goal: Tab) => {
      setShowGoals(false);
      setLastGoal(goal);
      try {
        window.localStorage.setItem('postra:video-last-goal', goal);
      } catch {
        // private mode — fine
      }
      const hasSource = !!(file || trimmedBlob);
      if ((goal === 'captions' || goal === 'formats') && !hasSource) {
        // Captions and formats need a clip — send the user straight to
        // picking one and continue to the tool as soon as it loads. Formats
        // used to open on a line of text instead.
        setPendingGoal(goal);
        setTab('trim');
        fileInputRef.current?.click();
        return;
      }
      // A goal parked earlier (its file picker cancelled) gives way to the
      // one just chosen, or the clip loaded next would jump to it.
      setPendingGoal(null);
      if (goal === 'captions') {
        handleSwitchToCaptions();
        return;
      }
      setTab(goal);
      if (goal === 'trim' && !hasSource) {
        fileInputRef.current?.click();
      }
    },
    [file, trimmedBlob, handleSwitchToCaptions]
  );

  const handleUseInPost = useCallback(async () => {
    if (uploadedMedia) {
      deliver([uploadedMedia]);
      return;
    }
    if (!trimmedBlob) return;
    const m = await ensureUploaded();
    if (m) deliver([m]);
  }, [uploadedMedia, trimmedBlob, ensureUploaded, deliver]);

  // "Just save" — upload the trimmed clip to the library and stay here.
  const handleSaveToLibrary = useCallback(async () => {
    const m = await ensureUploaded();
    if (m) {
      toaster.show(
        t('video_saved_to_library', 'Saved to media library - you can use it in any post.'),
        'success'
      );
    }
  }, [ensureUploaded, toaster, t]);

  const handleFormatsReady = useCallback(
    (newMedia: { id: string; path: string }) => {
      setUploadedMedia(newMedia);
      deliver([newMedia], 'formats');
    },
    [deliver]
  );

  const handleCaptionedReady = useCallback(
    (newMedia: { id: string; path: string }) => {
      setUploadedMedia(newMedia);
      deliver([newMedia], 'captions');
    },
    [deliver]
  );

  const handleStockImported = useCallback(
    (newMedia: { id: string; path: string }) => {
      deliver([newMedia], 'stock');
    },
    [deliver]
  );

  const handleComposedReady = useCallback(
    (newMedia: { id: string; path: string }, startedOn: Tab) => {
      deliver([newMedia], startedOn);
    },
    [deliver]
  );

  if (!browserSupported) {
    return (
      <div className="flex flex-col gap-3 p-6">
        <div className="text-sm text-textColor">
          <StudioIcon name="warning" size={14} className="inline-block shrink-0" />{' '}
          {t(
            'video_unsupported_browser',
            'Your browser does not support video editing (WebCodecs). Use Chrome, Edge or Safari 16.4+.'
          )}
        </div>
        {/* The Studio page is not a window: there, closeModal does nothing
            and the button was a dead end. Graphics and Photos stay one tab
            away. */}
        {mode !== 'studio' && (
          <Button onClick={closeModal}>{t('close', 'Close')}</Button>
        )}
      </div>
    );
  }

  // Formats/captions work on whatever clip is loaded — no forced trim first.
  const hasClip = !!(file || trimmedBlob);
  // With no clip, Trim, Formats and AI Captions all show the clip picker; the
  // tab that was asked for stays the highlighted one.
  const needsPick = !showGoals && !hasClip && tab === 'trim';
  const activeTab: Tab = needsPick && pendingGoal ? pendingGoal : tab;
  const pickTitle =
    activeTab === 'captions'
      ? t('video_pick_for_captions', 'Choose a video to caption.')
      : activeTab === 'formats'
      ? t('video_pick_for_formats', 'Choose a video to resize.')
      : t('video_select_file', 'Choose a video file to get started.');
  const tabs: { key: Tab; label: string; icon: StudioIconName; needsClip: boolean; onClick?: () => void }[] = [
    { key: 'trim', label: t('video_tab_trim', 'Trim'), icon: 'trim', needsClip: false },
    { key: 'formats', label: t('video_tab_formats', 'Formats'), icon: 'formats', needsClip: true },
    { key: 'captions', label: t('video_tab_captions', 'AI Captions'), icon: 'captions', needsClip: true, onClick: handleSwitchToCaptions },
    { key: 'stock', label: t('video_tab_stock', 'Stock B-roll'), icon: 'brollStock', needsClip: false },
    { key: 'text', label: t('video_tab_text', 'Text'), icon: 'textOnVideo', needsClip: false },
    { key: 'slideshow', label: t('video_tab_slideshow', 'Photos → video'), icon: 'photosToVideo', needsClip: false },
    { key: 'join', label: t('video_tab_join', 'Join clips'), icon: 'layers', needsClip: false },
  ];

  return (
    <div className="flex flex-col h-full bg-white/3 rounded-lg overflow-hidden">
      <div className="shrink-0 flex items-center justify-between px-4 py-2 border-b border-newBorder">
        <div className="flex gap-2 flex-wrap">
          <button
            onClick={() => setShowGoals(true)}
            title={t('video_goals_back', 'What do you want to make? - back to goals')}
            className={`text-xs px-2 py-1 rounded transition-colors ${
              showGoals
                ? 'bg-newAccent text-[#06222e] font-semibold'
                : 'bg-newColColor text-textColor hover:bg-white/[0.08]'
            }`}
          >
            <StudioIcon name="goals" size={16} />
          </button>
          {tabs.map((tDef) => (
            <button
              key={tDef.key}
              onClick={() => {
                setShowGoals(false);
                // The library picker sits over every tab: left open, it hid the
                // tab just chosen (Stock B-roll read as "No videos in your
                // library").
                setShowLibrary(false);
                // Formats and AI Captions used to be greyed out until a clip
                // was loaded, with nothing saying why or where to load one.
                // Now they open on the clip picker and carry on once it loads.
                if (tDef.needsClip && !hasClip) {
                  setPendingGoal(tDef.key);
                  setTab('trim');
                  return;
                }
                setPendingGoal(null);
                if (tDef.onClick) tDef.onClick();
                else setTab(tDef.key);
              }}
              disabled={isUploading || isConverting}
              className={`text-xs px-3 py-1 rounded transition-colors ${
                activeTab === tDef.key && !showGoals
                  ? 'bg-newAccent text-[#06222e] font-semibold'
                  : 'bg-newColColor text-textColor hover:bg-white/[0.08]'
              } disabled:opacity-40`}
            >
              <StudioIcon name={tDef.icon} size={15} />
              {tDef.label}
            </button>
          ))}
        </div>
        <div className="flex gap-2 min-w-0">
          {/* Trim, Formats and Captions work on the shared clip, and nothing
              said which one that was - after "From library" or a restored
              session the user had to guess. Text names its own clip. */}
          {file && !showGoals && ['trim', 'formats', 'captions'].includes(tab) && (
            <>
              <span
                className="self-center min-w-0 max-w-[240px] truncate text-[11px] text-textColor/60"
                title={file.name}
              >
                <StudioIcon name="done" size={12} className="inline-block" /> {file.name}
              </span>
              <button
                type="button"
                onClick={removeClip}
                disabled={isUploading || isConverting}
                title={t(
                  'video_clip_remove_hint',
                  'Close this clip and start with another one. Your media library stays as it is.'
                )}
                className="text-xs px-3 py-1 rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] transition-colors disabled:opacity-40"
              >
                {t('video_clip_remove', 'Remove clip')}
              </button>
            </>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            onChange={handleFileChange}
            className="hidden"
          />
          {/* These load the clip Trim, Formats and Captions share. On Photos
              → video they read as "add photos" and opened an empty list of
              videos; Stock and Text have their own sources. */}
          {(showGoals || ['trim', 'formats', 'captions'].includes(tab)) && (
            <>
              <button
                onClick={() => fileInputRef.current?.click()}
                className="text-xs px-3 py-1 rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] transition-colors"
              >
                {t('video_source_disk', 'From disk')}
              </button>
              <button
                onClick={() => setShowLibrary(true)}
                className="text-xs px-3 py-1 rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] transition-colors"
              >
                {t('video_source_library', 'From library')}
              </button>
            </>
          )}
        </div>
      </div>

      {(isUploading || restoringClip || isImportingLibrary || isConverting) && (
        <div className="shrink-0 px-4 py-1.5 bg-forth/10 border-b border-forth/30 text-xs text-textColor">
          {restoringClip
            ? t('video_restoring_clip', 'Restoring the clip from your last session…')
            : isImportingLibrary
            ? t('video_importing_clip', 'Loading the clip from your library…')
            : isConverting
            ? t('video_converting_clip', 'Converting the clip to MP4 - keep this page open…')
            : t('video_uploading_clip', 'Uploading the clip - keep this page open…')}
        </div>
      )}

      {delivered && (
        <div className="shrink-0 flex items-center gap-2 flex-wrap px-3 py-2 rounded-lg bg-forth/15 border border-forth/40 text-xs text-textColor">
          <span className="flex-1 min-w-[180px]">
            <StudioIcon name="done" size={14} className="inline-block shrink-0" />{' '}
            {t(
              'video_result_saved',
              'Saved to your media library - use it now or keep working.'
            )}
          </span>
          <Button size="sm" onClick={useDeliveredInPost}>
            {t('video_result_use', 'Use in post')} →
          </Button>
          <button
            onClick={() => setDelivered(null)}
            className="px-3 py-1 rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] transition-colors"
          >
            {t('video_result_stay', 'Keep working')}
          </button>
        </div>
      )}

      <div className="flex-1 overflow-auto relative">
        {showLibrary && (
          <div className="absolute inset-0 z-20">
            <VideoLibraryPicker
              onPick={loadFromLibrary}
              onClose={() => setShowLibrary(false)}
              busy={isImportingLibrary}
            />
          </div>
        )}
        {showGoals && (
          <div className="flex flex-col items-center justify-center h-full gap-4 p-6">
            <div className="text-sm font-semibold text-textColor">
              {t('video_goals_title', 'What do you want to make?')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full max-w-[560px]">
              {(
                [
                  { goal: 'slideshow' as Tab, icon: 'photosToVideo' as StudioIconName, label: t('video_goal_slideshow', 'Photos → Reels'), desc: t('video_goal_slideshow_desc', 'Turn a few photos into a video with motion') },
                  { goal: 'trim' as Tab, icon: 'trim' as StudioIconName, label: t('video_goal_trim', 'Trim a video'), desc: t('video_goal_trim_desc', 'Cut a clip to the right length') },
                  { goal: 'captions' as Tab, icon: 'captions' as StudioIconName, label: t('video_goal_captions', 'Add captions'), desc: t('video_goal_captions_desc', 'AI transcribes and burns in subtitles') },
                  { goal: 'text' as Tab, icon: 'textOnVideo' as StudioIconName, label: t('video_goal_text', 'Text on video'), desc: t('video_goal_text_desc', 'Overlay your message in brand style') },
                  { goal: 'stock' as Tab, icon: 'brollStock' as StudioIconName, label: t('video_goal_stock', 'Find stock B-roll'), desc: t('video_goal_stock_desc', 'Free clips to post or mix in') },
                  // Formats had a tab but no card, so the one job people arrive
                  // with — "I have a clip, I need it in the shape this platform
                  // wants" — was the only one this screen never offered.
                  { goal: 'formats' as Tab, icon: 'formats' as StudioIconName, label: t('video_goal_formats', 'Resize for platforms'), desc: t('video_goal_formats_desc', 'One clip, re-framed for Reels, TikTok, Feed') },
                  { goal: 'join' as Tab, icon: 'layers' as StudioIconName, label: t('video_goal_join', 'Join clips'), desc: t('video_goal_join_desc', 'Several clips become one video, with text and your logo') },
                ]
              ).map((g) => (
                <button
                  key={g.goal}
                  onClick={() => pickGoal(g.goal)}
                  className="relative text-left p-3 rounded-lg bg-newColColor hover:bg-white/[0.08] text-textColor transition-colors group"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <StudioIcon name={g.icon} size={18} />
                    {g.label}
                  </div>
                  <div className="text-[11px] text-textColor/60 group-hover:text-white/70 mt-0.5">
                    {g.desc}
                  </div>
                  {lastGoal === g.goal && (
                    <span className="absolute top-1.5 right-2 text-[11px] uppercase tracking-wide text-textColor/65 group-hover:text-white/60">
                      {t('video_goal_last', 'last used')}
                    </span>
                  )}
                </button>
              ))}
            </div>
            <div className="text-[11px] text-textColor/65 text-center">
              {t('video_goals_hint', 'Same tools as the tabs above - this is just the quickest way in.')}
              <br />
              {t('video_goals_free', 'Every tool here is included on all plans.')}
            </div>
          </div>
        )}
        {/* Tabs are mounted on first visit and then only hidden. They used to
            unmount, which threw away the SRT you had just edited, the photos
            you had lined up and any result you had not saved yet - and killed
            the render that was still going. The goals screen hides them the
            same way, because opening it used to cost the work too. Mounting
            lazily keeps the cost of the ones nobody opens at zero. */}
        {needsPick && !showLibrary && (
          <div className="flex flex-col items-center gap-3 p-8 text-center">
            <div className="text-sm text-textColor">{pickTitle}</div>
            <div className="flex gap-2">
              <Button onClick={() => fileInputRef.current?.click()}>
                {t('video_source_disk', 'From disk')}
              </Button>
              <Button secondary onClick={() => setShowLibrary(true)}>
                {t('video_source_library', 'From library')}
              </Button>
            </div>
          </div>
        )}
        {visited.has('trim') && (
          <div hidden={showGoals || tab !== 'trim'}>
            <VideoTrimmer file={file} onTrimmed={handleTrimmedExport} />
          </div>
        )}
        {visited.has('formats') && (
          <div hidden={showGoals || tab !== 'formats'}>
            <VideoMultiFormat
              key={sourceKey}
              source={source}
              onReady={handleFormatsReady}
            />
          </div>
        )}
        {visited.has('captions') && (
          <div hidden={showGoals || tab !== 'captions'}>
            <VideoCaptions
              key={sourceKey}
              mediaId={uploadedMedia?.id ?? null}
              source={source}
              onCaptioned={handleCaptionedReady}
            />
          </div>
        )}
        {visited.has('stock') && (
          <div hidden={showGoals || tab !== 'stock'}>
            <VideoStock onImported={handleStockImported} />
          </div>
        )}
        {visited.has('text') && (
          <div hidden={showGoals || tab !== 'text'}>
            <VideoTextOverlay
              key={sourceKey}
              source={source}
              onRemoveSource={removeClip}
              onReady={(media) => handleComposedReady(media, 'text')}
            />
          </div>
        )}
        {visited.has('slideshow') && (
          <div hidden={showGoals || tab !== 'slideshow'}>
            <VideoSlideshow
              onReady={(media) => handleComposedReady(media, 'slideshow')}
              onEdit={editResult}
            />
          </div>
        )}
        {visited.has('join') && (
          <div hidden={showGoals || tab !== 'join'}>
            <VideoJoin onReady={(media) => handleComposedReady(media, 'join')} />
          </div>
        )}
      </div>

      {trimmedBlob && !showGoals && tab === 'trim' && (
        <div className="px-4 py-2 border-t border-newBorder flex items-center justify-between gap-2">
          <div className="text-[11px] text-textColor/60">
            {t('video_trim_done', 'Trimmed. Continue to pick formats or use the single file.')}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleSaveToLibrary}
              disabled={isUploading}
              className="text-xs px-3 h-[28px] rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] transition-colors disabled:opacity-50"
            >
              <StudioIcon name="save" size={14} className="inline-block me-1" />{isUploading ? t('saving', 'Saving…') : t('save_to_library_btn', 'Save to library')}
            </button>
            <Button
              loading={isUploading}
              onClick={handleUseInPost}
              className="h-[28px]! text-xs!"
            >
              {t('video_use_in_post', 'Use in post')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
