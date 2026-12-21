import {
  browserKind,
  isInAppBrowser,
} from '@gitroom/nestjs-libraries/feature-events/browser.kind';

/**
 * What to tell somebody who adds a channel on a phone.
 *
 * A platform's sign-in page knows the accounts of the browser it opens in.
 * A browser built into another app (Instagram, Facebook, TikTok…) keeps its
 * own cookies, so the platform asks for a password there, and people who
 * only ever use the platform's app do not know it. The phone's own browser
 * is usually signed in already.
 *
 * - `in-app`: offer the phone's own browser.
 * - `phone`: say where a forgotten password is reset.
 * - `none`: a computer; nothing to add.
 *
 * Apps that open links in the system's own in-app tab send the same
 * User-Agent as Safari or Chrome, so they are told apart from neither and
 * get the `phone` hint.
 */
export interface PhoneHelp {
  kind: 'none' | 'phone' | 'in-app';
  system?: 'ios' | 'android';
  // The phone's own browser, by name.
  browser?: 'Safari' | 'Chrome';
}

export const phoneHelpFor = (userAgent: string | undefined): PhoneHelp => {
  const label = browserKind(userAgent, 'web');
  const system = label?.split(':')[0];
  if (system !== 'ios' && system !== 'android') return { kind: 'none' };
  return {
    kind: isInAppBrowser(label) ? 'in-app' : 'phone',
    system,
    browser: system === 'ios' ? 'Safari' : 'Chrome',
  };
};

/**
 * A link that opens an https page in Chrome on Android, from another app's
 * browser (developer.chrome.com/docs/android/intents). If Chrome is missing,
 * Android opens the page the fallback names: the same one, where it is.
 * iOS has no documented way for a page to open Safari.
 */
export const chromeIntentUrl = (pageUrl: string): string | null => {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  return (
    `intent://${url.host}${url.pathname}${url.search}` +
    `#Intent;scheme=https;package=com.android.chrome;` +
    `S.browser_fallback_url=${encodeURIComponent(url.toString())};end`
  );
};
