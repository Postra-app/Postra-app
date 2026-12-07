// Where the consent screen may send the browser after the server answers:
// the client's callback on the web, or an app's own scheme (cursor://), never
// a scheme the browser would run on this page (javascript:, data:). The
// server checks the stored address as well; this is the second lock.
const RUNS_ON_PAGE = ['javascript:', 'data:', 'blob:', 'file:', 'vbscript:', 'about:'];

export const consentRedirect = (url: unknown): string | null => {
  if (typeof url !== 'string' || !url) return null;
  try {
    return RUNS_ON_PAGE.includes(new URL(url).protocol) ? null : url;
  } catch {
    return null;
  }
};
