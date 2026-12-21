// A person who connects an AI assistant (Claude, ChatGPT) before their
// workspace has a plan leaves the consent screen to choose one. Once the plan
// is confirmed (check.payment), they are brought back to the same consent
// screen to finish connecting, instead of landing in the calendar with the
// assistant still waiting.
//
// Kept for this tab only (sessionStorage) and for an hour: an abandoned
// consent must not pull a later purchase back to an old screen.
const KEY = 'postra-consent-return';
const TTL_MS = 60 * 60 * 1000;
const CONSENT_PATH = '/oauth/authorize?';

/** Remember the consent screen this tab is on, to come back after a plan. */
export const rememberConsentReturn = (now = Date.now()) => {
  try {
    const url = window.location.pathname + window.location.search;
    if (!url.startsWith(CONSENT_PATH)) return;
    window.sessionStorage.setItem(KEY, JSON.stringify({ url, at: now }));
  } catch {
    // Storage is off in some private windows: the person goes back by hand.
  }
};

/**
 * The consent screen to go back to, once; undefined when there is none, it
 * is older than an hour, or it is not our consent screen.
 */
export const takeConsentReturn = (now = Date.now()): string | undefined => {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    if (!raw) return undefined;
    const { url, at } = JSON.parse(raw);
    if (typeof url !== 'string' || !url.startsWith(CONSENT_PATH))
      return undefined;
    if (typeof at !== 'number' || now - at > TTL_MS || now < at)
      return undefined;
    return url;
  } catch {
    return undefined;
  }
};
