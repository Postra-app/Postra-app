'use client';

import { FC, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import * as fabric from 'fabric';
import clsx from 'clsx';
import {
  useEditorStore,
  PLATFORM_SIZES,
  PlatformSize,
  EditorTool,
} from './editor.store';
import { useCarouselStore } from './carousel.store';
import { EditorToolbar } from './toolbar/editor-toolbar';
import { FormatBar } from './toolbar/format-bar';
import { CarouselStrip } from './carousel-strip';
import { WelcomeModal } from './welcome-modal';
import { dataUrlToBlob, repositionObjectFromTo } from './utils/multi-format-renderer';
import {
  installStudioFabricMetadata,
  wireStudioIds,
} from './utils/fabric-studio-metadata';
import { markAiGenerated } from './utils/ai-provenance';
import { markCredits } from './utils/stock-credit';
import { uploadDesign } from './utils/upload-design';
import { installStudioFabricControls } from './utils/fabric-controls';
import { computeSnap, edgesOf, SnapGuide } from './utils/canvas-snapping';
import { ExportMenu } from './export-menu';
import { ShortcutsSheet } from './shortcuts-sheet';
import { PropertyInspector } from './toolbar/property-inspector';
import { StudioIcon } from '@gitroom/frontend/components/studio/studio-icons';
import { renderDesignSpec, PostDesignSpec } from './utils/canvas-renderer';
import { withHistoryPaused, isHistoryPaused } from './utils/canvas-history';
import './fonts';

installStudioFabricMetadata();
installStudioFabricControls();

// A generated post design (flat headline/subtext/cta) versus a semantic
// StudioSpec (layer list) — they share the media `designSpec` column, told
// apart by shape.
const isPostDesignSpec = (spec: unknown): spec is PostDesignSpec =>
  !!spec &&
  typeof spec === 'object' &&
  'layout' in spec &&
  'headline' in spec &&
  'colors' in spec &&
  !('layers' in spec);
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useRouter } from 'next/navigation';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { Button } from '@gitroom/frontend/components/ui/button';
import {
  readDraft,
  writeDraft,
  clearDraft,
  draftSlides,
  jsonHasObjects,
} from './utils/draft-autosave';
import { loadCanvasFonts } from './utils/font-loading';
import { stampPlatform, readStampedPlatform, sameSurface } from './utils/canvas-format';
import { SaveIndicator, SaveState } from './save-indicator';
import { codeOfError, reportFeature } from '@gitroom/react/helpers/report.feature';
import {
  RefusedAnswer,
  startStudioAction,
  studioFailed,
} from '@gitroom/frontend/components/studio/studio-action';

const MultiFormatModal = lazy(() =>
  import('./multi-format-modal').then((m) => ({ default: m.MultiFormatModal }))
);

const HISTORY_EVENTS = ['object:modified', 'object:added', 'object:removed'] as const;

interface PostDesignEditorProps {
  setMedia: (params: { id: string; path: string; credit?: string | null }[]) => void;
  closeModal: () => void;
  width?: number;
  height?: number;
  mode?: 'composer' | 'studio';
  loadMediaId?: string;
  /** The file's address, for a picture whose id is not the library's. */
  loadMediaPath?: string;
}

// How much of the canvas area the artboard is allowed to take when fitted, so
// it never touches the edges of its container.
const CANVAS_FIT_PADDING = 32;
const MIN_ZOOM = 0.05;
/** Snap tolerance in screen pixels, converted to canvas units at use. */
const SNAP_THRESHOLD_PX = 7;
/** Nudge steps in canvas units; Shift is the coarse one. */
const NUDGE_SMALL = 1;
const NUDGE_LARGE = 10;
/** So a duplicate lands next to its original rather than exactly on it. */
const DUPLICATE_OFFSET = 16;
const MAX_ZOOM = 4;
/** Inputs that hold a caret; Ctrl+Z and Delete there belong to the text. */
const TYPING_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);
const NUDGE_KEYS = { ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1 };

/**
 * Adds a copy of `source` next to it and selects it, as one undo step. A
 * multiple selection is copied object by object: added as it was, the
 * selection box itself became a single object that could not be taken apart.
 */
const pasteCopyOf = async (
  c: fabric.Canvas,
  source: fabric.FabricObject
): Promise<fabric.FabricObject> => {
  const copy: fabric.FabricObject = await source.clone();
  await withHistoryPaused(c, () => {
    c.discardActiveObject();
    copy.set({
      left: (source.left ?? 0) + DUPLICATE_OFFSET,
      top: (source.top ?? 0) + DUPLICATE_OFFSET,
    });
    if (copy instanceof fabric.ActiveSelection) {
      copy.canvas = c;
      copy.forEachObject((o) => c.add(o));
    } else {
      c.add(copy);
    }
    copy.setCoords();
    c.setActiveObject(copy);
    c.requestRenderAll();
  });
  return copy;
};

const PostDesignEditor: FC<PostDesignEditorProps> = ({
  setMedia,
  closeModal,
  width,
  height,
  mode = 'composer',
  loadMediaId,
  loadMediaPath,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fabricRef = useRef<fabric.Canvas | null>(null);
  const [exporting, setExporting] = useState(false);
  const [savingToLibrary, setSavingToLibrary] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [multiFormatOpen, setMultiFormatOpen] = useState(false);
  const fetch = useFetch();
  const router = useRouter();
  const toaster = useToaster();
  const t = useT();
  const user = useUser();

  // Draft autosave (crash/refresh/tab-switch insurance). Refs, not state, so
  // the once-only canvas effect and its interval never see stale values.
  // The draft's slot. A file opened with "Edit in Studio" keeps its own, so
  // opening it does not overwrite the unfinished design in the usual slot
  // (it did, without a word, on the first autosave).
  const orgIdRef = useRef('default');
  orgIdRef.current = `${user?.orgId || 'default'}${
    loadMediaId ? `:media:${loadMediaId}` : ''
  }`;
  const [restoringDraft, setRestoringDraft] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  // Copy/paste keeps its own clipboard: the system one carries text, and a
  // Fabric object cannot survive a round trip through it.
  // The copy as a promise: cloning finishes later (an image is loaded again),
  // and a paste straight after the copy has to wait for it, not find the
  // clipboard empty or holding the previous copy.
  const clipboardRef = useRef<Promise<fabric.FabricObject> | null>(null);

  const { platform, setPlatform, pushHistory, setCanvasReady, setTool } =
    useEditorStore();
  const canvasReady = useEditorStore((s) => s.canvasReady);
  const canUndo = useEditorStore((s) => s.historyIndex > 0);
  const canRedo = useEditorStore((s) => s.historyIndex < s.history.length - 1);
  const carouselSlideCount = useCarouselStore((s) =>
    s.isCarouselMode ? s.slides.length : 0
  );

  /** The canvas area we have to draw into; measured, with a fallback for the
   *  first paint before the ResizeObserver has run. */
  const viewportRef = useRef<HTMLDivElement>(null);
  const viewportSizeRef = useRef({ width: 760, height: 560 });
  /** Zoom the user asked for. Null means "keep fitting me to the window". */
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const manualZoomRef = useRef<number | null>(null);
  const [zoomLabel, setZoomLabel] = useState(1);
  /** What the last autosave actually did, so the editor can show it. */
  const [saveState, setSaveState] = useState<SaveState | null>(null);
  // Closing or refreshing the tab with a design the browser could not keep
  // asks first (the browser's own question; the text is the browser's).
  useEffect(() => {
    if (!saveState || saveState.result === 'saved') return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [saveState]);

  const fitScale = useCallback((p: PlatformSize) => {
    const { width, height } = viewportSizeRef.current;
    const usableW = Math.max(120, width - CANVAS_FIT_PADDING * 2);
    const usableH = Math.max(120, height - CANVAS_FIT_PADDING * 2);
    return Math.min(usableW / p.width, usableH / p.height);
  }, []);

  const getScale = useCallback(
    (p: PlatformSize) => manualZoomRef.current ?? fitScale(p),
    [fitScale]
  );

  const isRestoringRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const saveStateRef = useRef<(() => void) | null>(null);
  const prevPlatformRef = useRef(platform);
  /** Set once the design has been exported or saved — the draft is spent. */
  const draftDoneRef = useRef(false);
  // The design as it was when saved or exported. Work after that is new work:
  // the flag alone switched autosave off for the rest of the session, so a
  // refresh lost everything made after one "Save to library".
  const doneJsonRef = useRef<string | null>(null);
  /** Whether this editor ever held a design, so "empty" can be read correctly. */
  const hadContentRef = useRef(false);
  // What this tab last wrote to (or restored from) the draft. A tab writes
  // only when its design has changed since: every open Studio tab used to
  // write every 30 seconds, so one left open in the background put its older
  // design back over the newer one being worked on in another tab.
  const draftSigRef = useRef<string | null>(null);
  const markDraftSeenRef = useRef<(() => void) | null>(null);
  const currentDraftSigRef = useRef<(() => string) | null>(null);
  // The design last saved to the library, by its draft signature.
  const libraryCoveredSigRef = useRef<string | null>(null);

  useEffect(() => {
    if (!canvasRef.current) return;

    const p = width && height ? { key: 'custom', label: 'Custom', width, height } : platform;
    if (width && height) setPlatform(p);

    const scale = getScale(p);
    const c = new fabric.Canvas(canvasRef.current, {
      width: p.width * scale,
      height: p.height * scale,
      backgroundColor: '#1a1a2e',
      selection: true,
    });

    c.setZoom(scale);

    // Without guides every layout in Studio is eyeballed. Snap the dragged
    // object to the edges and centres of the others and of the artboard, and
    // draw the line it matched on the overlay canvas.
    let guides: SnapGuide[] = [];
    c.on('object:moving', (e) => {
      const target = e.target;
      if (!target) return;
      const others = c
        .getObjects()
        .filter((o) => o !== target && o.visible !== false)
        .map((o) => {
          const r = o.getBoundingRect();
          return edgesOf(r.left, r.top, r.width, r.height);
        });
      const rect = target.getBoundingRect();
      const moving = edgesOf(rect.left, rect.top, rect.width, rect.height);
      // the tolerance is in screen pixels, so it must not stretch with zoom
      const { dx, dy, next } = (() => {
        const r = computeSnap(moving, others, {
          width: useEditorStore.getState().platform.width,
          height: useEditorStore.getState().platform.height,
        }, SNAP_THRESHOLD_PX / c.getZoom());
        return { ...r, next: r.guides };
      })();
      guides = next;
      if (dx || dy) {
        target.set({ left: (target.left ?? 0) + dx, top: (target.top ?? 0) + dy });
        target.setCoords();
      }
    });

    const clearGuides = () => {
      guides = [];
      c.requestRenderAll();
    };
    c.on('object:modified', clearGuides);
    c.on('mouse:up', clearGuides);

    c.on('after:render', () => {
      if (!guides.length) return;
      const ctx = c.getSelectionContext();
      const zoom = c.getZoom();
      ctx.save();
      ctx.strokeStyle = '#a78bfa';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      for (const g of guides) {
        ctx.beginPath();
        if (g.axis === 'x') {
          ctx.moveTo(g.at * zoom, 0);
          ctx.lineTo(g.at * zoom, c.getHeight());
        } else {
          ctx.moveTo(0, g.at * zoom);
          ctx.lineTo(c.getWidth(), g.at * zoom);
        }
        ctx.stroke();
      }
      ctx.restore();
      // renderAll only wipes the selection canvas when Fabric itself has drawn
      // on it, so lines painted here survive the drag and stay on screen until
      // the next interaction. Claiming the canvas puts them back under Fabric's
      // own housekeeping.
      c.contextTopDirty = true;
    });

    fabricRef.current = c;
    prevPlatformRef.current = p;
    wireStudioIds(c);
    setCanvasReady(true);

    // The store outlives the editor, so without this a freshly opened Studio
    // started with Undo enabled and would restore the PREVIOUS session's canvas
    // — possibly another organisation's design.
    useEditorStore.getState().resetHistory();

    const saveState = () => {
      // Bulk loads (templates, AI designs, carousel slides) pause history and
      // commit once at the end — see withHistoryPaused.
      if (isRestoringRef.current || isHistoryPaused(c)) return;
      // Stamped, so that undoing across a format switch restores the frame the
      // coordinates belong to instead of dropping them onto the current one.
      pushHistory(
        stampPlatform(
          JSON.stringify(c.toJSON()),
          useEditorStore.getState().platform
        )
      );
    };
    saveStateRef.current = saveState;
    saveState();

    HISTORY_EVENTS.forEach((evt) => c.on(evt, saveState));

    const snapshotDraft = () => {
      if (isRestoringRef.current) return;
      // The design has been exported or saved: re-writing it here would bring
      // it back as a "restored draft" the next time Studio opens, long after
      // the user considered it finished.
      if (draftDoneRef.current) {
        if (JSON.stringify(c.toJSON()) === doneJsonRef.current) return;
        draftDoneRef.current = false;
      }
      const liveJson = JSON.stringify(c.toJSON());
      const carousel = useCarouselStore.getState();
      const slides = draftSlides(liveJson, carousel);
      const platformKey = useEditorStore.getState().platform.key;
      const sig = JSON.stringify([liveJson, slides, carousel.currentSlideIndex, platformKey]);
      if (sig === draftSigRef.current) return;
      // An empty slide on screen is not an empty carousel.
      const hasContent =
        c.getObjects().length > 0 || !!slides?.some(jsonHasObjects);
      if (hasContent) hadContentRef.current = true;
      if (!hasContent) {
        // Emptying a canvas that HELD something is deliberate, so drop the
        // draft. An editor that never held anything (a second tab, say) must
        // leave the stored draft alone — otherwise simply opening Studio in
        // another tab wiped the design being worked on in the first.
        if (hadContentRef.current) {
          clearDraft(orgIdRef.current);
          draftSigRef.current = null;
        }
        return;
      }
      const result = writeDraft(orgIdRef.current, {
        canvasJson: liveJson,
        platformKey,
        savedAt: Date.now(),
        ...(slides
          ? { slides, slideIndex: carousel.currentSlideIndex }
          : {}),
      });
      if (result === 'saved') draftSigRef.current = sig;
      // Not kept in the browser, but this very design is in the library:
      // nothing to warn about.
      if (result !== 'saved' && sig === libraryCoveredSigRef.current) {
        setSaveState(null);
        return;
      }
      setSaveState({ result, at: Date.now() });
    };
    currentDraftSigRef.current = () => {
      const liveJson = JSON.stringify(c.toJSON());
      const carousel = useCarouselStore.getState();
      return JSON.stringify([
        liveJson,
        draftSlides(liveJson, carousel),
        carousel.currentSlideIndex,
        useEditorStore.getState().platform.key,
      ]);
    };
    markDraftSeenRef.current = () => {
      draftSigRef.current = currentDraftSigRef.current?.() ?? null;
    };
    const autosave = window.setInterval(snapshotDraft, 30_000);
    // React cleanup never runs on a browser refresh/close — pagehide is the
    // only chance to snapshot there.
    window.addEventListener('pagehide', snapshotDraft);

    return () => {
      window.clearInterval(autosave);
      window.removeEventListener('pagehide', snapshotDraft);
      // Unmount fires on modal close and on the Graphics↔Video tab switch —
      // snapshot one last time so neither silently loses the design.
      snapshotDraft();
      HISTORY_EVENTS.forEach((evt) => c.off(evt, saveState));
      c.dispose();
      fabricRef.current = null;
      saveStateRef.current = null;
      setCanvasReady(false);
      useCarouselStore.getState().exitCarouselMode();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const c = fabricRef.current;
    if (!c) return;
    if (prevPlatformRef.current.key === platform.key) return;

    const prev = prevPlatformRef.current;
    const next = platform;

    isRestoringRef.current = true;
    c.getObjects().forEach((obj) =>
      repositionObjectFromTo(obj, prev.width, prev.height, next.width, next.height)
    );

    const newScale = getScale(next);
    c.setDimensions({ width: next.width * newScale, height: next.height * newScale });
    c.setZoom(newScale);
    c.renderAll();

    prevPlatformRef.current = next;
    isRestoringRef.current = false;

    saveStateRef.current?.();
  }, [platform, getScale]);

  /** Resize the drawing surface to a scale and tell the canvas about it. */
  const applyScale = useCallback((scale: number) => {
    const c = fabricRef.current;
    if (!c) return;
    const p = useEditorStore.getState().platform;
    c.setDimensions({ width: p.width * scale, height: p.height * scale });
    c.setZoom(scale);
    c.requestRenderAll();
    setZoomLabel(scale);
  }, []);

  const refit = useCallback(() => {
    const p = useEditorStore.getState().platform;
    applyScale(manualZoomRef.current ?? fitScale(p));
  }, [applyScale, fitScale]);

  /** restoreState is mounted once and must not re-create itself on every zoom
   *  change, so it reaches the current refit through a ref. */
  const refitRef = useRef<(() => void) | null>(null);
  const toasterRef = useRef<((text: string, type?: 'success' | 'warning') => void) | null>(null);
  const tRef = useRef<((key: string, fallback: string) => string) | null>(null);
  useEffect(() => {
    toasterRef.current = toaster.show;
    tRef.current = t;
  }, [toaster, t]);
  useEffect(() => {
    refitRef.current = refit;
  }, [refit]);

  const zoomTo = useCallback(
    (next: number | null) => {
      manualZoomRef.current =
        next === null ? null : Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
      setManualZoom(manualZoomRef.current);
      refit();
    },
    [refit]
  );

  /** The canvas used to be a fixed 560px tall whatever the window was doing:
   *  an Instagram story rendered 315px wide, and on a big screen a quarter of
   *  the area sat empty. Measure the space instead, and re-fit when it or the
   *  format changes - unless the user has picked their own zoom. */
  useEffect(() => {
    const host = viewportRef.current;
    if (!host || !canvasReady) return;
    const measure = () => {
      const { width, height } = host.getBoundingClientRect();
      if (!width || !height) return;
      viewportSizeRef.current = { width, height };
      if (manualZoomRef.current === null) refit();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [canvasReady, refit]);

  /** The inspector lives in its own column, so the editor - not the panel -
   *  has to know whether anything is selected. */
  useEffect(() => {
    const c = fabricRef.current;
    if (!c || !canvasReady) return;
    const sync = () => setHasSelection(!!c.getActiveObject());
    sync();
    const events = ['selection:created', 'selection:updated', 'selection:cleared'] as const;
    events.forEach((e) => c.on(e, sync));
    return () => events.forEach((e) => c.off(e, sync));
  }, [canvasReady]);

  /** Ctrl/Cmd+wheel zooms around the pointer, like every other canvas tool.
   *  The artboard is a real DOM element inside a scrolling box, so keeping the
   *  point under the cursor is a scroll adjustment rather than a matrix. */
  useEffect(() => {
    const host = viewportRef.current;
    if (!host || !canvasReady) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const c = fabricRef.current;
      if (!c) return;
      const before = c.getZoom();
      const next = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, before * (1 - e.deltaY / 400))
      );
      if (next === before) return;
      const rect = host.getBoundingClientRect();
      const px = e.clientX - rect.left + host.scrollLeft;
      const py = e.clientY - rect.top + host.scrollTop;
      manualZoomRef.current = next;
      setManualZoom(next);
      applyScale(next);
      const ratio = next / before;
      host.scrollLeft = px * ratio - (e.clientX - rect.left);
      host.scrollTop = py * ratio - (e.clientY - rect.top);
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    return () => host.removeEventListener('wheel', onWheel);
  }, [canvasReady, applyScale]);

  const restoreState = useCallback((json: string | null): Promise<void> => {
    if (!json || !fabricRef.current || !saveStateRef.current)
      return Promise.resolve();
    const c = fabricRef.current;
    const handler = saveStateRef.current;

    isRestoringRef.current = true;
    HISTORY_EVENTS.forEach((evt) => c.off(evt, handler));

    // The coordinates in this JSON belong to the format it was saved in. Move
    // the editor there first, and tell the format effect the move is already
    // accounted for, so it does not reposition everything a second time.
    const stamped = readStampedPlatform(json);
    if (stamped && !sameSurface(stamped, useEditorStore.getState().platform)) {
      prevPlatformRef.current = stamped;
      useEditorStore.getState().setPlatform(stamped);
    }

    return c
      .loadFromJSON(json)
      .then(async () => {
        // A restored design names its fonts. Loading them before the first
        // render is what keeps a reopened project identical to the one saved.
        await loadCanvasFonts(c);
        if (stamped) refitRef.current?.();
        c.renderAll();
        useEditorStore.getState().setBgColor(c.backgroundColor as string || '#1a1a2e');
      })
      .catch((err) => {
        studioFailed('studio.design.open', err);
        // A truncated draft, a design whose image 404s, a snapshot from an
        // older format: any of these rejected here, and because the listeners
        // were still detached and isRestoringRef still true, the editor went
        // quietly read-only — nothing was recorded and nothing said why.
        toasterRef.current?.(
          tRef.current?.(
            'studio_restore_failed',
            'That design could not be reopened. Nothing was changed.'
          ) ?? 'That design could not be reopened.',
          'warning'
        );
      })
      .finally(() => {
        isRestoringRef.current = false;
        HISTORY_EVENTS.forEach((evt) => c.on(evt, handler));
      });
  }, []);

  useEffect(() => {
    if (!loadMediaId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(
          `/media/${loadMediaId}${
            loadMediaPath ? `?path=${encodeURIComponent(loadMediaPath)}` : ''
          }`
        );
        if (cancelled || !fabricRef.current) return;
        // A deleted (or foreign) item is a 404 with a JSON body: read as data
        // it had no design and no path, so Studio opened blank without a word.
        if (!res.ok) {
          toaster.show(
            res.status === 404
              ? t(
                  'load_media_deleted',
                  'This design is no longer in your media library. It may have been deleted.'
                )
              : t('load_media_failed', 'Failed to load media for editing.'),
            'warning'
          );
          return;
        }
        const data = await res.json();
        if (data?.canvasJson) {
          restoreState(data.canvasJson);
          return;
        }
        // A branded draft the agent produced server-side: rebuild an editable
        // canvas from its design spec (rather than loading the flat PNG), so
        // the user can keep editing headline / colours / layout in Studio.
        if (data?.designSpec && isPostDesignSpec(data.designSpec)) {
          await withHistoryPaused(fabricRef.current, () =>
            renderDesignSpec(
              fabricRef.current!,
              data.designSpec as PostDesignSpec,
              useEditorStore.getState().platform
            )
          );
          return;
        }
        if (data?.path) {
          // `path` is already an absolute CDN URL (the S3 storage returns one),
          // so prefixing the static directory — which on production IS that CDN
          // — produced "https://cdn…https://cdn…/x.jpg" and every "Edit design"
          // on a plain uploaded image failed to load.
          const url = data.path;
          const img = await fabric.Image.fromURL(url, { crossOrigin: 'anonymous' });
          const c = fabricRef.current;
          const w = c.getWidth() / c.getZoom();
          const h = c.getHeight() / c.getZoom();
          const scale = Math.min(w / (img.width || 1), h / (img.height || 1));
          img.set({
            left: w / 2,
            top: h / 2,
            originX: 'center',
            originY: 'center',
            scaleX: scale,
            scaleY: scale,
            selectable: true,
          });
          c.add(img);
          c.renderAll();
          saveStateRef.current?.();
        }
      } catch (err) {
        studioFailed('studio.design.open', err);
        toaster.show(
          t('load_media_failed', 'Failed to load media for editing.'),
          'warning'
        );
      }
    };
    load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadMediaId]);

  useEffect(() => {
    return useCarouselStore.subscribe((state, prev) => {
      if (state.pendingSlideSwitch === null) return;
      if (state.pendingSlideSwitch === prev.pendingSlideSwitch) return;
      const c = fabricRef.current;
      if (!c) return;
      const targetIndex = state.pendingSlideSwitch;
      const targetSlide = state.slides[targetIndex];
      const currentJson = JSON.stringify(c.toJSON());
      useCarouselStore.getState().commitSlideSwitch(currentJson);
      // History is one list for the whole canvas: an Undo after a switch
      // loaded the previous slide's state here, and the next switch saved it
      // over this slide. Each slide starts its own history.
      const startHistory = () => {
        useEditorStore.getState().resetHistory();
        saveStateRef.current?.();
      };
      if (targetSlide?.canvasJson) {
        restoreState(targetSlide.canvasJson).then(startHistory);
      } else {
        const handler = saveStateRef.current;
        isRestoringRef.current = true;
        if (handler) HISTORY_EVENTS.forEach((evt) => c.off(evt, handler));
        c.clear();
        c.backgroundColor = useEditorStore.getState().bgColor;
        c.renderAll();
        isRestoringRef.current = false;
        if (handler) HISTORY_EVENTS.forEach((evt) => c.on(evt, handler));
        startHistory();
      }
    });
  }, [restoreState]);

  // Auto-restore the last unsaved draft as soon as the canvas exists — coming
  // back to Studio (from /media, the Video tab, a refresh…) should show the
  // design where you left it, not an empty canvas behind a "Restore?" banner.
  useEffect(() => {
    const c = fabricRef.current;
    if (!canvasReady || loadMediaId || !c) return;
    const draft = readDraft(orgIdRef.current);
    // Never clobber content that is already on the canvas (e.g. a media item
    // loaded by another path before this effect ran).
    if (!draft || c.getObjects().length > 0) return;

    const target = PLATFORM_SIZES.find((p) => p.key === draft.platformKey);
    if (target && target.key !== prevPlatformRef.current.key) {
      // Resize the canvas by hand and pre-sync prevPlatformRef so the
      // platform-change effect doesn't reposition layers that are already in
      // the draft's coordinate space.
      prevPlatformRef.current = target;
      setPlatform(target);
      const scale = getScale(target);
      c.setDimensions({
        width: target.width * scale,
        height: target.height * scale,
      });
      c.setZoom(scale);
    }
    // A carousel comes back whole, on the slide that was on screen.
    let canvasJson = draft.canvasJson;
    if (draft.slides) {
      const index = Math.min(
        Math.max(0, draft.slideIndex ?? 0),
        draft.slides.length - 1
      );
      const carousel = useCarouselStore.getState();
      carousel.replaceAllSlides(
        draft.slides.map((json, i) => ({
          id: `slide-draft-${i}-${Date.now().toString(36)}`,
          canvasJson: json,
        }))
      );
      useCarouselStore.setState({ currentSlideIndex: index });
      canvasJson = draft.slides[index] || draft.canvasJson;
    }
    setRestoringDraft(true);
    // Push the restored state into history, otherwise the first undo after a
    // restore would jump back to the initial empty canvas with no way forward.
    restoreState(canvasJson)
      .then(() => {
        saveStateRef.current?.();
        // The draft holds this design already: nothing to write until it changes.
        markDraftSeenRef.current?.();
      })
      .finally(() => setRestoringDraft(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasReady]);

  const handleUndo = useCallback(() => {
    restoreState(useEditorStore.getState().undo());
  }, [restoreState]);

  const handleRedo = useCallback(() => {
    restoreState(useEditorStore.getState().redo());
  }, [restoreState]);

  /**
   * Draw a design at exactly the format's size. Scaling the on-screen canvas
   * by 1/zoom rounds through the displayed width, so a 1600×900 design came
   * out 1599×900; the carousel and "All formats" already went
   * through a canvas of the right size, now every export does.
   */
  const renderJsonToDataUrl = useCallback(
    async (
      canvasJson: string,
      width: number,
      height: number,
      format: 'jpeg' | 'png'
    ): Promise<string> => {
      const tempEl = document.createElement('canvas');
      tempEl.width = width;
      tempEl.height = height;
      const c = new fabric.StaticCanvas(tempEl, {
        width,
        height,
        backgroundColor: '#1a1a2e',
      });
      try {
        await c.loadFromJSON(canvasJson);
        await loadCanvasFonts(c);
        c.renderAll();
        // JPEG, not PNG: photo backgrounds make PNGs several MB and the upload
        // dominates export time. The canvas is always opaque, platforms
        // recompress anyway — only "Download PNG" keeps the lossless format.
        return c.toDataURL({
          format,
          quality: format === 'jpeg' ? 0.92 : 1,
          multiplier: 1,
        });
      } finally {
        c.dispose();
      }
    },
    []
  );

  const renderSlideToBlob = useCallback(
    async (canvasJson: string, width: number, height: number): Promise<Blob> => {
      const dataUrl = await renderJsonToDataUrl(canvasJson, width, height, 'jpeg');
      return dataUrlToBlob(dataUrl);
    },
    [renderJsonToDataUrl]
  );

  /** The design on screen, at the format's exact size. */
  const exportCurrent = useCallback(
    (format: 'jpeg' | 'png') => {
      const { width, height } = useEditorStore.getState().platform;
      return renderJsonToDataUrl(
        JSON.stringify(fabricRef.current!.toJSON()),
        width,
        height,
        format
      );
    },
    [renderJsonToDataUrl]
  );

  // In the composer the export lands in the open post; in standalone /studio
  // there is no post to attach to, so carry the saved media into a fresh post
  // on /launches (NewPost picks up the query param and opens the post modal).
  const finishExport = useCallback(
    (uploaded: { id: string; path: string; credit?: string | null }[]) => {
      // The design is safely in the library/post now — stop nagging about it.
      // The flag matters as much as the clear: unmount snapshots the canvas one
      // last time, and without it the just-posted design was written straight
      // back and offered as a "restored draft" on the next visit.
      draftDoneRef.current = true;
      doneJsonRef.current = fabricRef.current ? JSON.stringify(fabricRef.current.toJSON()) : null;
      clearDraft(orgIdRef.current);
      if (mode === 'studio') {
        router.push(
          `/launches?newPostMedia=${encodeURIComponent(
            JSON.stringify(uploaded)
          )}`
        );
        return;
      }
      setMedia(uploaded);
      closeModal();
    },
    [mode, router, setMedia, closeModal]
  );

  const handleExport = useCallback(async () => {
    if (!fabricRef.current) return;
    setExporting(true);
    const startedAt = Date.now();
    let feature: 'studio.export.image' | 'studio.export.carousel' =
      'studio.export.image';

    try {
      const carouselState = useCarouselStore.getState();
      const isCarousel = carouselState.isCarouselMode && carouselState.slides.length > 1;
      if (isCarousel) feature = 'studio.export.carousel';

      if (isCarousel) {
        const currentJson = JSON.stringify(fabricRef.current.toJSON());
        const slides = carouselState.slides.map((s, i) =>
          i === carouselState.currentSlideIndex ? { ...s, canvasJson: currentJson } : s
        );

        const uploaded: { id: string; path: string; credit?: string | null }[] = [];
        for (let i = 0; i < slides.length; i += 1) {
          const slide = slides[i];
          if (!slide.canvasJson) continue;
          const blob = await renderSlideToBlob(slide.canvasJson, platform.width, platform.height);
          // Every slide in before anything closes: a refused one keeps the
          // carousel and its draft.
          uploaded.push(
            await uploadDesign(fetch, blob, `slide-${i + 1}.jpg`, slide.canvasJson)
          );
        }

        useCarouselStore.getState().exitCarouselMode();
        reportFeature(feature, 'ok', { startedAt });
        finishExport(uploaded);
        return;
      }

      // JPEG for the same reason as renderSlideToBlob — upload size dominates.
      const dataUrl = await exportCurrent('jpeg');

      const canvasJson = stampPlatform(
        JSON.stringify(fabricRef.current.toJSON()),
        useEditorStore.getState().platform
      );
      const blob = dataUrlToBlob(dataUrl);
      const uploaded = await uploadDesign(fetch, blob, 'design.jpg', canvasJson);
      reportFeature(feature, 'ok', { startedAt });
      finishExport([uploaded]);
    } catch (err) {
      reportFeature(feature, 'failed', { code: codeOfError(err), startedAt });
      // Studio, the design and its draft stay; only the export did not happen.
      toaster.show(
        t(
          'export_failed_design_kept',
          'The design was not added. It is still here, so you can try again.'
        ),
        'warning'
      );
    } finally {
      setExporting(false);
    }
  }, [fetch, finishExport, toaster, t, platform.width, platform.height, renderSlideToBlob, exportCurrent]);

  const handleDownload = useCallback(async () => {
    if (!fabricRef.current) return;
    const startedAt = Date.now();
    try {
      const dataUrl = await exportCurrent('png');
      const link = document.createElement('a');
      link.download = `postra-design-${Date.now()}.png`;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      reportFeature('studio.download', 'ok', { startedAt });
    } catch (err) {
      reportFeature('studio.download', 'failed', {
        code: codeOfError(err),
        startedAt,
      });
      throw err;
    }
  }, [exportCurrent]);

  // Save the design into the media library (so it's reusable in any post)
  // WITHOUT attaching to a post or closing — this is the "get it out" action
  // in standalone /studio, where setMedia/closeModal are no-ops and the only
  // alternative was Download PNG (→ laptop, not the app). With asTemplate the
  // same Media row is flagged as a reusable org template ("Your templates"
  // section in the Templates panel).
  const saveDesignToLibrary = useCallback(
    async (asTemplate: boolean) => {
      if (!fabricRef.current) return;
      // JPEG for the same reason as renderSlideToBlob — upload size dominates.
      const dataUrl = await exportCurrent('jpeg');
      const canvasJson = stampPlatform(
        JSON.stringify(fabricRef.current.toJSON()),
        useEditorStore.getState().platform
      );
      const blob = dataUrlToBlob(dataUrl);
      const formData = new FormData();
      formData.append('file', blob, asTemplate ? 'template.jpg' : 'design.jpg');
      markAiGenerated(formData, canvasJson);
      markCredits(formData, canvasJson);
      const uploaded = await fetch('/media/upload-simple', { method: 'POST', body: formData });
      if (!uploaded.ok) throw new RefusedAnswer(uploaded.status);
      const data = await uploaded.json();
      // A refused design (over the size limit) used to end in "Saved" and a
      // deleted draft, leaving only a flat JPEG.
      const savedCanvas = await fetch(`/media/${data.id}/canvas`, {
        method: 'PUT',
        body: JSON.stringify({ canvasJson }),
      });
      if (!savedCanvas.ok) throw new RefusedAnswer(savedCanvas.status);
      if (asTemplate) {
        await fetch(`/media/${data.id}/template`, {
          method: 'PUT',
          body: JSON.stringify({ isTemplate: true }),
        });
      }
      // In a carousel only the slide on screen was saved: the draft holds
      // the other slides, and clearing it lost them on the next reload.
      // It stays until the whole carousel goes out.
      const carousel = useCarouselStore.getState();
      if (carousel.isCarouselMode && carousel.slides.length > 1) return;
      draftDoneRef.current = true;
      doneJsonRef.current = fabricRef.current ? JSON.stringify(fabricRef.current.toJSON()) : null;
      clearDraft(orgIdRef.current);
    },
    [fetch, exportCurrent]
  );

  const handleSaveToLibrary = useCallback(async () => {
    if (!fabricRef.current || savingToLibrary) return;
    const action = startStudioAction('studio.save');
    setSavingToLibrary(true);
    try {
      await saveDesignToLibrary(false);
      action.ok();
      // This version is in the library now: no warning about it until the
      // design changes again. The draft itself is still written as usual.
      // A carousel saves only the slide on screen: its other slides live only
      // in the draft, so the warning stays.
      const carousel = useCarouselStore.getState();
      if (!(carousel.isCarouselMode && carousel.slides.length > 1)) {
        libraryCoveredSigRef.current = currentDraftSigRef.current?.() ?? null;
        setSaveState(null);
      }
      toaster.show(
        t(
          'saved_to_library',
          'Saved to media library - you can use it in any post.'
        ),
        'success'
      );
    } catch (err) {
      action.failed(err);
      toaster.show(
        t('save_library_failed', 'Failed to save to library.'),
        'warning'
      );
    } finally {
      setSavingToLibrary(false);
    }
  }, [saveDesignToLibrary, toaster, t, savingToLibrary]);

  const handleSaveAsTemplate = useCallback(async () => {
    if (!fabricRef.current || savingTemplate) return;
    if (!fabricRef.current.getObjects().length) {
      toaster.show(
        t('template_save_empty', 'The canvas is empty - design something first.'),
        'warning'
      );
      return;
    }
    const action = startStudioAction('studio.save');
    setSavingTemplate(true);
    try {
      await saveDesignToLibrary(true);
      action.ok();
      // Jump to the Templates panel so the fresh template is visible in
      // "Your templates" right away — a toast alone left users hunting for
      // where the design went. If the panel was already open it would not
      // remount, so it is told to read the list again.
      useEditorStore.getState().templatesChanged();
      setTool('templates');
      toaster.show(
        t(
          'template_saved',
          'Saved as your template - find it in the Templates panel.'
        ),
        'success'
      );
    } catch (err) {
      action.failed(err);
      toaster.show(
        t('template_save_failed', 'Failed to save the template.'),
        'warning'
      );
    } finally {
      setSavingTemplate(false);
    }
  }, [saveDesignToLibrary, toaster, t, savingTemplate, setTool]);

  const handleDelete = useCallback(() => {
    if (!fabricRef.current) return;
    const active = fabricRef.current.getActiveObjects();
    if (!active.length) {
      toaster.show(
        t('delete_no_selection', 'Select an object on the canvas first'),
        'warning'
      );
      return;
    }
    const c = fabricRef.current;
    // One removal per object: several selected objects took as many Ctrl+Z.
    void withHistoryPaused(c, () => {
      c.discardActiveObject();
      active.forEach((obj) => c.remove(obj));
      c.renderAll();
    });
  }, [toaster, t]);

  useEffect(() => {
    // Typing in a panel field — an AI prompt, a stock search, a hex value — or
    // editing text on the canvas is not "editing the design": the browser's own
    // undo belongs to the caret, and Delete belongs to the characters.
    const isTypingTarget = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      // Only fields with a caret. A slider or a colour well keeps the focus
      // after a click, and Ctrl+Z there used to do nothing at all.
      if (
        (el instanceof HTMLInputElement && TYPING_INPUTS.has(el.type)) ||
        el.tagName === 'TEXTAREA' ||
        el.isContentEditable
      ) {
        return true;
      }
      const active = fabricRef.current?.getActiveObject() as
        | { isEditing?: boolean }
        | undefined;
      return !!active?.isEditing;
    };

    const onKey = (e: KeyboardEvent) => {
      // The editor stays mounted (hidden) while the Video tab is open — its
      // global shortcuts must not fire at an invisible canvas. One of our own
      // modals (Welcome, All formats) owns the keyboard for the same reason;
      // the search is scoped to this editor so the composer's modal, which
      // hosts Studio, doesn't count as "on top".
      if (!canvasRef.current?.offsetParent) return;
      if (rootRef.current?.querySelector('[role="dialog"]')) return;
      if (isTypingTarget(e.target)) return;
      // A slider, colour well or list keeps its own keys (arrows move the
      // slider); only undo and redo reach the design from there.
      const inControl =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;

      if (!inControl && (e.key === 'Delete' || e.key === 'Backspace')) {
        handleDelete();
      }
      // Shift turns 'z' into 'Z', so the redo branch never ran and the tooltip
      // promising Ctrl+Shift+Z was wrong. Ctrl+Y is the other common binding.
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
      if ((e.metaKey || e.ctrlKey) && key === 'y') {
        e.preventDefault();
        handleRedo();
      }
      if (inControl) return;

      const c = fabricRef.current;
      if (!c) return;
      const active = c.getActiveObject();

      // Duplicate, in place with a small offset so the copy is visible and
      // grabbable rather than hidden exactly under the original.
      if ((e.metaKey || e.ctrlKey) && key === 'd') {
        e.preventDefault();
        if (!active) return;
        void pasteCopyOf(c, active);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && key === 'a') {
        e.preventDefault();
        const objects = c.getObjects().filter((o) => o.selectable !== false);
        if (!objects.length) return;
        c.discardActiveObject();
        c.setActiveObject(
          new fabric.ActiveSelection(objects, { canvas: c })
        );
        c.requestRenderAll();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && key === 'c') {
        if (!active) return;
        e.preventDefault();
        clipboardRef.current = active.clone();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && key === 'v') {
        const pending = clipboardRef.current;
        if (!pending) return;
        e.preventDefault();
        // Paste twice in a row and the second copy lands next to the first;
        // a detached clone, because a multiple selection empties itself once
        // it is deselected.
        const next = pending
          .then((source) => pasteCopyOf(c, source))
          .then((copy) => copy.clone());
        clipboardRef.current = next;
        next.catch(() => {
          if (clipboardRef.current === next) clipboardRef.current = pending;
        });
        return;
      }

      if (e.key === 'Escape') {
        c.discardActiveObject();
        c.requestRenderAll();
        return;
      }

      // Tool hotkeys, the letters every editor uses. No modifier, so the
      // typing guard above is what keeps them out of a text object.
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        // Layouts disagree about what "?" is: some report the character, some
        // report "/" with Shift held. Accept both.
        if (e.key === '?' || (e.shiftKey && e.key === '/')) {
          e.preventDefault();
          setShortcutsOpen(true);
          return;
        }
        const tools: Record<string, EditorTool> = {
          v: 'select',
          t: 'text',
          r: 'shapes',
          i: 'icons',
          l: 'layers',
        };
        const tool = tools[key];
        if (tool) {
          e.preventDefault();
          setTool(tool);
          return;
        }
      }

      // Arrow keys nudge; Shift moves in bigger steps, the way every editor does
      const nudges: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      const nudge = nudges[e.key];
      if (nudge && active) {
        e.preventDefault();
        const step = e.shiftKey ? NUDGE_LARGE : NUDGE_SMALL;
        active.set({
          left: (active.left ?? 0) + nudge[0] * step,
          top: (active.top ?? 0) + nudge[1] * step,
        });
        active.setCoords();
        c.requestRenderAll();
        // One history entry per burst, recorded when the key comes up: a held
        // arrow repeats many times a second and used to fill the history.
        nudging = true;
      }
    };
    let nudging = false;
    const onKeyUp = (e: KeyboardEvent) => {
      if (!nudging || !(e.key in NUDGE_KEYS)) return;
      nudging = false;
      saveStateRef.current?.();
    };
    // A key released outside the window never sends keyup here.
    const onBlur = () => {
      if (!nudging) return;
      nudging = false;
      saveStateRef.current?.();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [handleDelete, handleUndo, handleRedo, setTool]);

  return (
    <div
      ref={rootRef}
      className="studio-root dark flex flex-col h-full min-h-0 bg-white/3 rounded-lg overflow-hidden"
    >
      <div className="flex flex-1 min-h-0">
        <EditorToolbar canvas={fabricRef} />

        {/* min-w-0 keeps the 1080px canvas from expanding this column past the
            viewport (it scrolls inside overflow-auto instead) — without it the
            right side of the action bar ("Use in post") lands off-screen. */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {saveState && saveState.result !== 'saved' && (
            // A design the browser could not keep was lost on a refresh with
            // only a small yellow word to show for it.
            <div
              role="alert"
              className="shrink-0 flex items-center gap-2 px-4 py-2 bg-yellow-400/15 border-b border-yellow-400/40 text-[13px] text-textColor"
            >
              <StudioIcon name="warning" size={16} />
              <span>
                {t(
                  'studio_autosave_off_hint',
                  'This design is too large to keep in the browser. Save it to your library so a refresh cannot lose it.'
                )}
              </span>
            </div>
          )}
          {restoringDraft && (
            <div className="shrink-0 flex items-center gap-2 px-4 py-2 bg-forth/10 border-b border-forth/30 text-xs text-textColor">
              <span>
                {t(
                  'studio_draft_restoring',
                  'Restoring your last design…'
                )}
              </span>
            </div>
          )}
          <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2 border-b border-newBorder">
            <div className="flex gap-2">
              <button
                onClick={handleUndo}
                disabled={!canUndo}
                className="h-8 px-3 text-sm rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] disabled:opacity-30 transition-colors"
                title={t('undo_tooltip', 'Undo (Ctrl+Z)')}
              >
                <StudioIcon name="undo" size={16} />
              </button>
              <button
                onClick={handleRedo}
                disabled={!canRedo}
                className="h-8 px-3 text-sm rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] disabled:opacity-30 transition-colors"
                title={t('redo_tooltip', 'Redo (Ctrl+Shift+Z)')}
              >
                <StudioIcon name="redo" size={16} />
              </button>
              <button
                onClick={handleDelete}
                className="h-8 px-3 text-sm rounded-sm bg-newColColor text-textColor hover:bg-red-500 hover:text-white transition-colors"
                title={t('delete_tooltip', 'Delete selected object (Delete)')}
              >
                <StudioIcon name="delete" size={16} />
              </button>
              {/* The shortcuts only help someone who knows they exist. */}
              <button
                onClick={() => setShortcutsOpen(true)}
                className="h-8 px-3 text-sm rounded-sm bg-newColColor text-textColor hover:bg-white/[0.08] transition-colors"
                title={t('shortcuts_tooltip', 'Keyboard shortcuts (?)')}
                aria-label={t('shortcuts_tooltip', 'Keyboard shortcuts (?)')}
              >
                <StudioIcon name="shortcuts" size={16} />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <SaveIndicator state={saveState} />
              <ExportMenu
                label={t('export_menu', 'Export')}
                items={[
                  {
                    key: 'library',
                    icon: 'save',
                    label: savingToLibrary
                      ? t('saving', 'Saving…')
                      : carouselSlideCount > 1
                      ? t('save_slide_to_library_btn', 'Save this slide to library')
                      : t('save_to_library_btn', 'Save to library'),
                    hint: t('save_to_library_hint', 'Save to media library - use it in any post'),
                    disabled: savingToLibrary,
                    onSelect: handleSaveToLibrary,
                  },
                  {
                    key: 'template',
                    icon: 'saveTemplate',
                    label: savingTemplate
                      ? t('saving', 'Saving…')
                      : t('template_save_btn', 'Save as template'),
                    hint: t('template_save_hint', 'Save this design as a reusable template for your team'),
                    disabled: savingTemplate,
                    onSelect: handleSaveAsTemplate,
                  },
                  {
                    key: 'download',
                    icon: 'download',
                    label: t('download_png', 'Download PNG'),
                    hint: t('download_png_hint', 'Download the graphic as a PNG file'),
                    onSelect: handleDownload,
                  },
                  {
                    key: 'formats',
                    icon: 'formats',
                    label: t('multi_format_button', 'All formats'),
                    hint: t('multi_format_hint', 'Generate {{count}} variants for all platforms', {
                      count: PLATFORM_SIZES.filter((p) => p.key !== 'custom').length,
                    }),
                    onSelect: () => setMultiFormatOpen(true),
                  },
                ]}
              />
              <Button
                loading={exporting}
                onClick={handleExport}
                className="h-[32px]! text-xs!"
              >
                {carouselSlideCount > 1
                  ? t('use_carousel_in_post', 'Export {n} slides').replace(
                      '{n}',
                      String(carouselSlideCount)
                    )
                  : t('use_in_post', 'Use in Post')}
              </Button>
            </div>
          </div>

          <div
            ref={viewportRef}
            className="flex-1 min-h-0 flex items-center justify-center bg-black/30 overflow-auto p-4"
          >
            <div className="shadow-2xl rounded-xs shrink-0">
              <canvas ref={canvasRef} />
            </div>
          </div>

          <div className="shrink-0 flex items-center justify-end gap-1 px-4 py-1.5 border-t border-newBorder">
            <button
              onClick={() => zoomTo((manualZoomRef.current ?? zoomLabel) / 1.2)}
              className="h-7 w-7 rounded-sm text-textColor/70 hover:bg-white/[0.08] hover:text-textColor transition-colors"
              title={t('zoom_out', 'Zoom out')}
              aria-label={t('zoom_out', 'Zoom out')}
            >
              −
            </button>
            <span className="min-w-[46px] text-center text-[11px] tabular-nums text-textColor/70">
              {Math.round(zoomLabel * 100)}%
            </span>
            <button
              onClick={() => zoomTo((manualZoomRef.current ?? zoomLabel) * 1.2)}
              className="h-7 w-7 rounded-sm text-textColor/70 hover:bg-white/[0.08] hover:text-textColor transition-colors"
              title={t('zoom_in', 'Zoom in')}
              aria-label={t('zoom_in', 'Zoom in')}
            >
              +
            </button>
            <button
              onClick={() => zoomTo(null)}
              className={clsx(
                'h-7 px-2 rounded-sm text-[11px] transition-colors',
                manualZoom === null
                  ? 'text-textColor/70'
                  : 'text-textColor hover:bg-white/[0.08]'
              )}
              title={t('zoom_fit_hint', 'Fit the design to the window')}
            >
              {t('zoom_fit', 'Fit')}
            </button>
            <button
              onClick={() => zoomTo(1)}
              className="h-7 px-2 rounded-sm text-[11px] text-textColor/70 hover:bg-white/[0.08] hover:text-textColor transition-colors"
              title={t('zoom_100_hint', 'Show the design at its real size')}
            >
              100%
            </button>
          </div>

          <div className="shrink-0">
            <CarouselStrip fabricRef={fabricRef} />
          </div>

          <div className="shrink-0">
            <FormatBar />
          </div>
        </div>

        {/* Properties used to sit under the tool panel in the same 280px
            column, so choosing a font meant scrolling past the templates and
            the swatches. They get their own column, and only when there is
            something selected to describe. */}
        {hasSelection && (
          <aside className="w-[260px] shrink-0 min-h-0 overflow-y-auto border-s border-newBorder p-3">
            <PropertyInspector canvas={fabricRef} />
          </aside>
        )}
      </div>

      {multiFormatOpen && (
        <Suspense fallback={null}>
          <MultiFormatModal
            canvasRef={fabricRef}
            srcWidth={platform.width}
            srcHeight={platform.height}
            mode={mode}
            setMedia={setMedia}
            onClose={() => setMultiFormatOpen(false)}
            closeParent={closeModal}
          />
        </Suspense>
      )}

      <ShortcutsSheet
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <WelcomeModal />
    </div>
  );
};

export default PostDesignEditor;
export { PostDesignEditor };
