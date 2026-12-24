/**
 * A tab that was open while a new version went out asks for a script the
 * server no longer has, and the screen falls over with a ChunkLoadError.
 * Loading the page again brings the new version, so the boundary does that
 * by itself instead of showing "Something went wrong".
 *
 * Next.js reloads on its own only when a navigation answers with another
 * deployment id (docs: next.config.js `deploymentId`, "Version Skew"); a
 * missing script is listed there as a symptom with no handling of its own.
 * Keeping the scripts of earlier builds in a shared store would remove the
 * cause; until then this is the recovery.
 */
const KEY = 'postra:stale-build-reload';
// One reload, then the screen with the buttons: a script that is still
// missing after a reload is not a stale tab, and reloading again would loop.
export const STALE_BUILD_RELOAD_GAP_MS = 60_000;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const sessionStore = (): Store | undefined => {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : undefined;
  } catch {
    // Storage can be blocked; without it there is no way to stop a loop.
    return undefined;
  }
};

/** A script or stylesheet of the build that could not be loaded. */
export const isStaleBuildError = (error: unknown) => {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return (
    name === 'ChunkLoadError' ||
    (typeof message === 'string' &&
      /(Loading|Failed to load) (CSS )?chunk/i.test(message))
  );
};

/** Whether this tab may reload for the error: not if it just did. */
export const canReloadForStaleBuild = (
  error: unknown,
  store: Store | undefined = sessionStore(),
  now = Date.now()
) => {
  if (!store || !isStaleBuildError(error)) return false;
  try {
    const last = Number(store.getItem(KEY));
    return !(last > 0 && now - last < STALE_BUILD_RELOAD_GAP_MS);
  } catch {
    return false;
  }
};

/** Remembers the reload so that the next failure shows the screen. */
export const noteStaleBuildReload = (
  store: Store | undefined = sessionStore(),
  now = Date.now()
) => {
  try {
    store?.setItem(KEY, String(now));
    return !!store;
  } catch {
    return false;
  }
};

// A render can run more than once for the same error; it is claimed once.
const claimed = new WeakSet<object>();

/**
 * Whether the boundary reloads for this error. True only when the reload
 * was also remembered, so that a second failure cannot reload again.
 */
export const claimStaleBuildReload = (error: unknown) => {
  if (!error || typeof error !== 'object') return false;
  if (claimed.has(error)) return true;
  if (!canReloadForStaleBuild(error) || !noteStaleBuildReload()) return false;
  claimed.add(error);
  return true;
};

export const reloadPage = () => window.location.reload();
