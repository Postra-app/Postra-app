'use client';

import { useEffect } from 'react';
import { reportPageNotFound } from '@gitroom/react/helpers/report.feature';
import { useFeatureReporter } from '@gitroom/frontend/components/layout/feature.reporter';

/**
 * Says that the app showed "Page not found" and for which address (ids
 * replaced, no query), so a dead link inside the app or in one of our mails
 * shows up in the feature events instead of only on the customer's screen.
 */
export const NotFoundReport = (): null => {
  useEffect(() => {
    reportPageNotFound(window.location.pathname);
  }, []);
  return null;
};

/**
 * The same for the global "Page not found" (an address that matches no
 * route): that page is a document of its own, outside the app's layout, so
 * it brings the sender with it.
 */
export const GlobalNotFoundReport = ({
  backendUrl,
  isSecured,
}: {
  backendUrl: string;
  isSecured: boolean;
}): null => {
  useFeatureReporter(backendUrl, isSecured);
  useEffect(() => {
    reportPageNotFound(window.location.pathname);
  }, []);
  return null;
};
