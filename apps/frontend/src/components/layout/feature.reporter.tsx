'use client';

import { useEffect } from 'react';
import { customFetch } from '@gitroom/helpers/utils/custom.fetch.func';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { usePathname } from 'next/navigation';
import {
  flushFeatureEvents,
  isSignedOutPage,
  reportErrorShown,
  reportPageHidden,
  reportPageShown,
  setFeatureReporter,
  setPageLeaving,
} from '@gitroom/react/helpers/report.feature';
import { messageReason } from '@gitroom/react/helpers/message.reason';

/**
 * Sends the browser's feature events (reportFeature) to the API, with the
 * session the rest of the app uses. Mounted once, app-wide.
 *
 * Deliberately not the app's useFetch: its response hook sends a 401 to the
 * sign-in page and puts a toast on a 429 or 5xx. A report sent from the
 * sign-in page itself (no session yet, 401) would loop, and a refused report
 * is nothing the customer should see. A page that is being left sends what
 * is still queued (keepalive lets the request outlive the page).
 */
const STAYED_AFTER_MS = 5000;

export const FeatureReporter = (): null => {
  const { backendUrl, isSecured } = useVariables();
  useFeatureReporter(backendUrl, isSecured);
  usePageViews();
  useAlertsShown();
  return null;
};

const ALERT = '[role="alert"]';
// The same alert drawn again (a list refreshed, a panel reopened) is one.
const SAME_ALERT_MS = 60_000;

/**
 * Errors shown inside the page and not as a toast: a panel that did not
 * load, a refused form. They are marked `role="alert"` for screen readers,
 * and that is also how they are found here, so a new one is reported without
 * anybody remembering to. `data-not-an-error` leaves out a standing notice.
 */
export const useAlertsShown = () => {
  useEffect(() => {
    const seen = new Map<string, number>();
    const report = (alert: Element) => {
      const text = alert.textContent?.trim();
      if (!text || alert.closest('[data-not-an-error]')) return;
      if (isSignedOutPage(window.location.pathname)) return;
      const reason = `alert.${messageReason(text)}`;
      const id = `${window.location.pathname} ${reason}`;
      const now = Date.now();
      if (now - (seen.get(id) ?? -SAME_ALERT_MS) < SAME_ALERT_MS) return;
      seen.set(id, now);
      reportErrorShown(window.location.pathname, reason);
    };
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        // The text of an alert that was already there changed.
        if (change.type === 'characterData') {
          const alert = change.target.parentElement?.closest(ALERT);
          if (alert) report(alert);
          continue;
        }
        change.addedNodes.forEach((node) => {
          if (!(node instanceof Element)) {
            // An alert that is always there and empty until it has a text.
            const alert = (change.target as Element).closest?.(ALERT);
            if (alert) report(alert);
            return;
          }
          if (node.matches(ALERT)) report(node);
          node.querySelectorAll(ALERT).forEach(report);
        });
      }
    });
    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    // What came with the page, before anybody was watching.
    document.querySelectorAll(ALERT).forEach(report);
    return () => observer.disconnect();
  }, []);
};

/**
 * The session's timeline: which screen came up and when the tab was left.
 * `visibilitychange` is the event phones send when somebody switches to
 * another app or closes the tab; `pagehide` covers a full navigation away.
 */
const usePageViews = () => {
  const pathname = usePathname();
  useEffect(() => {
    if (
      pathname &&
      !isSignedOutPage(pathname) &&
      document.visibilityState !== 'hidden'
    ) {
      reportPageShown(pathname);
    }
  }, [pathname]);
  useEffect(() => {
    const visibility = () =>
      document.visibilityState === 'hidden'
        ? reportPageHidden()
        : !isSignedOutPage(window.location.pathname) &&
          reportPageShown(window.location.pathname);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', reportPageHidden);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', reportPageHidden);
    };
  }, []);
};

/**
 * The same sender for a page outside the app's layout (the global "Page not
 * found" is its own document, with no providers): it is given the address
 * of the API instead of reading it from the app's context.
 */
export const useFeatureReporter = (backendUrl: string, isSecured: boolean) => {
  useEffect((): (() => void) | undefined => {
    if (!backendUrl) return undefined;
    const send = customFetch(
      { baseUrl: backendUrl },
      undefined,
      undefined,
      isSecured
    );
    setFeatureReporter((events) =>
      send('/telemetry/events', {
        method: 'POST',
        body: JSON.stringify({ events }),
        keepalive: true,
      })
    );
    // From here on the browser cancels the page's requests; those are not
    // requests that went unanswered (reportUnansweredRequest).
    const leave = () => {
      setPageLeaving(true);
      flushFeatureEvents();
    };
    const back = () => setPageLeaving(false);
    // `beforeunload` comes first, but the customer can still stay (a "leave
    // without saving?" prompt): a page that is still here a moment later
    // did not leave, and its requests count again.
    let stayed: ReturnType<typeof setTimeout> | undefined;
    const mayLeave = () => {
      leave();
      clearTimeout(stayed);
      stayed = setTimeout(back, STAYED_AFTER_MS);
    };
    window.addEventListener('pagehide', leave);
    window.addEventListener('beforeunload', mayLeave);
    window.addEventListener('pageshow', back);
    return () => {
      clearTimeout(stayed);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('beforeunload', mayLeave);
      window.removeEventListener('pageshow', back);
      setFeatureReporter(undefined);
    };
  }, [backendUrl, isSecured]);
};
