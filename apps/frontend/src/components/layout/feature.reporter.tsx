'use client';

import { useEffect } from 'react';
import { customFetch } from '@gitroom/helpers/utils/custom.fetch.func';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import {
  flushFeatureEvents,
  setFeatureReporter,
  setPageLeaving,
} from '@gitroom/react/helpers/report.feature';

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
export const FeatureReporter = (): null => {
  const { backendUrl, isSecured } = useVariables();
  useFeatureReporter(backendUrl, isSecured);
  return null;
};

/**
 * The same sender for a page outside the app's layout (the global "Page not
 * found" is its own document, with no providers): it is given the address
 * of the API instead of reading it from the app's context.
 */
export const useFeatureReporter = (backendUrl: string, isSecured: boolean) => {
  useEffect((): (() => void) | undefined => {
    if (!backendUrl) return undefined;
    const send = customFetch({ baseUrl: backendUrl }, undefined, undefined, isSecured);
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
    window.addEventListener('pagehide', leave);
    window.addEventListener('beforeunload', leave);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('beforeunload', leave);
      window.removeEventListener('pageshow', back);
      setFeatureReporter(undefined);
    };
  }, [backendUrl, isSecured]);
};
