// Instagram and Threads send someone who is signed in on from the consent
// address to one their iPhone app claims. Safari opened the app, which said
// "The profile you're looking for doesn't exist", and the channel could not be
// connected. Safari leaves an address to the browser when the page opens it
// more than a second after the tap (tried on an iPhone, iOS 26, 29 December
// 2026: 1.2 s after the answer of our server stays in Safari; at once, through
// a page of ours or with a refresh header opens the app).
const APP_TAKES_OVER = ['instagram-standalone', 'threads'];
export const AFTER_TAP_MS = 1_200;

const onApplePhone = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  // An iPad says it is a Mac.
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export const waitsAfterTap = (identifier: string) =>
  APP_TAKES_OVER.includes(identifier) && onApplePhone();

/** Leaves Postra for the platform's sign-in, and stays in the browser. */
export const goToPlatform = (
  identifier: string,
  url: string,
  open: (url: string) => void = (address) => {
    window.location.href = address;
  }
) => {
  if (!waitsAfterTap(identifier)) {
    open(url);
    return;
  }
  setTimeout(() => open(url), AFTER_TAP_MS);
};
