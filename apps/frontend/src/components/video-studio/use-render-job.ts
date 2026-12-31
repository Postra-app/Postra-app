'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import {
  RegisterCancel,
  RenderJobRunner,
} from '@gitroom/frontend/components/video-studio/render-job';
import {
  startStudioAction,
  StudioAction,
} from '@gitroom/frontend/components/studio/studio-action';

export interface RenderJob {
  busy: boolean;
  /** 0..100, for the progress bar. */
  progress: number;
  setProgress: (value: number) => void;
  /** The user pressed Cancel and we are waiting for the pipeline to stop. */
  cancelling: boolean;
  run: <T>(
    fn: (signal: AbortSignal, register: RegisterCancel) => Promise<T>
  ) => Promise<T | null>;
  cancel: () => void;
}

/**
 * React wrapper around {@link RenderJobRunner} — state for the buttons, and
 * the start and end of every render under the name of the tool.
 */
export function useRenderJob(feature: StudioAction): RenderJob {
  const runner = useMemo(() => new RenderJobRunner(), []);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [cancelling, setCancelling] = useState(false);

  const cancelledRef = useRef(false);

  const run = useCallback(
    async <T,>(
      fn: (signal: AbortSignal, register: RegisterCancel) => Promise<T>
    ): Promise<T | null> => {
      const action = startStudioAction(feature);
      cancelledRef.current = false;
      setBusy(true);
      setCancelling(false);
      setProgress(0);
      try {
        const result = await runner.run(fn);
        if (result !== null) action.ok();
        else action.refused(cancelledRef.current ? 'Cancelled' : 'NoResult');
        return result;
      } catch (err) {
        action.failed(err);
        throw err;
      } finally {
        setBusy(false);
        setCancelling(false);
      }
    },
    [runner, feature]
  );

  const cancel = useCallback(() => {
    if (!runner.busy) return;
    cancelledRef.current = true;
    setCancelling(true);
    runner.cancel();
  }, [runner]);

  return { busy, progress, setProgress, cancelling, run, cancel };
}
