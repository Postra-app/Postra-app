// Google refuses sign-in from browsers built into other apps ("embedded
// webviews": Google OAuth 2.0 Policies; enforced since 30 September 2021,
// error 403 disallowed_useragent). Facebook, Instagram, Threads, TikTok,
// LinkedIn, Snapchat and Pinterest open links in such a browser, and our
// adverts run in the first two, so someone who taps "Google" there hits
// Google's error page. These are the user agents those apps send; an
// Android WebView marks itself with "; wv)".
// https://developers.google.com/identity/protocols/oauth2/policies
const IN_APP = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Barcelona|musical_ly|BytedanceWebview|TikTok|LinkedInApp|Snapchat|Pinterest|; wv\)/i;

export const isInAppBrowser = (userAgent: string) => IN_APP.test(userAgent);
