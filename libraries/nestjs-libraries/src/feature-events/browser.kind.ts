/**
 * The kind of browser a request came from, as `<system>:<browser>`:
 * `ios:safari`, `android:chrome`, `android:in-app-instagram`, `ios:app`.
 *
 * It exists for the channel connection funnel. A platform's sign-in page
 * knows the customer only in the browser where they are already signed in to
 * that platform. A browser built into another app (Instagram, Facebook,
 * TikTok) keeps its own cookies, so the platform asks for a password there,
 * and people who do not know it give up.
 *
 * ⚠️ A heuristic, not a fact. No platform documents its in-app User-Agent
 * token; the ones below are the widely observed ones. Chrome documents `wv`
 * for an Android WebView. An app that opens links in the system's own
 * in-app tab (SFSafariViewController, Chrome Custom Tabs) sends the same
 * User-Agent as Safari or Chrome and cannot be told apart here: the ChatGPT
 * app on iOS does that (measured 2026-12-21).
 *
 * The label is all that is kept: never the User-Agent itself.
 */
const IN_APP: [RegExp, string][] = [
  [/\bInstagram\b/i, 'instagram'],
  [/\b(FBAN|FBAV|FB_IAB|FBIOS)\b/, 'facebook'],
  [/musical_ly|BytedanceWebview|\bTikTok\b|trill_/i, 'tiktok'],
  [/\bLinkedInApp\b/i, 'linkedin'],
  [/\bSnapchat\b/i, 'snapchat'],
  [/\bPinterest\b/i, 'pinterest'],
  [/\bThreads\b|\bBarcelona\b/, 'threads'],
  [/\bTwitter\b/i, 'x'],
  [/\bChatGPT\b|\bOpenAI\b/i, 'chatgpt'],
  [/\bClaude\b/i, 'claude'],
  [/\bGSA\//, 'google'],
];

const REGULAR: [RegExp, string][] = [
  [/\b(EdgiOS|EdgA|Edg)\//, 'edge'],
  [/\bSamsungBrowser\//, 'samsung'],
  [/\b(FxiOS|Firefox)\//, 'firefox'],
  [/\b(OPR|OPT|OPiOS)\//, 'opera'],
  [/\b(CriOS|Chrome|Chromium)\//, 'chrome'],
  [/\bSafari\//, 'safari'],
];

const systemOf = (ua: string) =>
  /\b(iPhone|iPad|iPod)\b/.test(ua)
    ? 'ios'
    : /\bAndroid\b/.test(ua)
    ? 'android'
    : /\b(Windows|Macintosh|X11|CrOS|Linux)\b/.test(ua)
    ? 'desktop'
    : 'other';

export const browserKind = (
  userAgent: unknown,
  client?: string
): string | undefined => {
  const ua = typeof userAgent === 'string' ? userAgent.slice(0, 600) : '';
  if (client === 'mobile') {
    // The phone app: okhttp on Android, CFNetwork on iOS.
    const system = /okhttp|Android/i.test(ua)
      ? 'android'
      : /CFNetwork|Darwin|iPhone|iPad|iOS/i.test(ua)
      ? 'ios'
      : 'other';
    return `${system}:app`;
  }
  if (!ua) return undefined;
  const system = systemOf(ua);
  for (const [token, name] of IN_APP) {
    if (token.test(ua)) return `${system}:in-app-${name}`;
  }
  // An Android WebView says so (`; wv)`); on iOS a WKWebView leaves out the
  // `Safari/` token every real browser there sends.
  if (
    (system === 'android' && /;\s*wv\)/.test(ua)) ||
    (system === 'ios' && /AppleWebKit\//.test(ua) && !/Safari\//.test(ua))
  ) {
    return `${system}:in-app-other`;
  }
  for (const [token, name] of REGULAR) {
    if (token.test(ua)) return `${system}:${name}`;
  }
  return `${system}:other`;
};

/** True for a browser built into another app. */
export const isInAppBrowser = (kind?: string | null) =>
  !!kind && kind.includes(':in-app-');
