// The key of an "Ask for approval" link lives after "#" in /review#<key>
// (it lets anyone holding it answer for the client), and the browser SDK
// records the whole address: in an event's request, in navigation
// breadcrumbs and in traces. It never leaves the browser.
const REVIEW_KEY = /(\/review)#[^\s"'?&]*/g;

export const withoutReviewKey = (value: unknown) =>
  typeof value === 'string' ? value.replace(REVIEW_KEY, '$1#[key]') : value;

type Scrubbable = {
  request?: { url?: string };
  breadcrumbs?: { data?: Record<string, unknown>; message?: string }[];
};

export const scrubReviewKey = <T>(event: T): T => {
  const e = event as unknown as Scrubbable;
  if (e?.request?.url) {
    e.request.url = withoutReviewKey(e.request.url) as string;
  }
  for (const crumb of e?.breadcrumbs ?? []) {
    scrubBreadcrumb(crumb);
  }
  return event;
};

export const scrubBreadcrumb = <T>(crumb: T): T => {
  const c = crumb as unknown as { data?: Record<string, unknown>; message?: string };
  if (c?.message) {
    c.message = withoutReviewKey(c.message) as string;
  }
  for (const key of ['from', 'to', 'url']) {
    if (c?.data && key in c.data) {
      c.data[key] = withoutReviewKey(c.data[key]);
    }
  }
  return crumb;
};
