'use client';

import { useEffect } from 'react';
import { reportPageNotFound } from '@gitroom/react/helpers/report.feature';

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
