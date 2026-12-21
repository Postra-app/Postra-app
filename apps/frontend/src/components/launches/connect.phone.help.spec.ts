import { chromeIntentUrl, phoneHelpFor } from './connect.phone.help';

const UA = {
  instagramIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0.0 (iPhone15,2; iOS 18_1; en_GB; en; scale=3.00; 1179x2556; 0)',
  facebookAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.0;]',
  safariIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

// Somebody who only uses the platform's app does not know the password, and
// a browser inside another app is where the platform asks for it.
describe('help for adding a channel on a phone', () => {
  it('offers the phone own browser inside another app', () => {
    expect(phoneHelpFor(UA.instagramIos)).toEqual({ kind: 'in-app', system: 'ios', browser: 'Safari' });
    expect(phoneHelpFor(UA.facebookAndroid)).toEqual({ kind: 'in-app', system: 'android', browser: 'Chrome' });
  });

  it('gives the password hint in the phone own browser', () => {
    expect(phoneHelpFor(UA.safariIos)).toEqual({ kind: 'phone', system: 'ios', browser: 'Safari' });
    expect(phoneHelpFor(UA.chromeAndroid)).toEqual({ kind: 'phone', system: 'android', browser: 'Chrome' });
  });

  it('adds nothing on a computer or without a User-Agent', () => {
    expect(phoneHelpFor(UA.chromeMac)).toEqual({ kind: 'none' });
    expect(phoneHelpFor(undefined)).toEqual({ kind: 'none' });
  });
});

describe('the link that opens Chrome on Android', () => {
  it('keeps the page and its query, and falls back to the same page', () => {
    expect(chromeIntentUrl('https://app.postra.co.uk/launches?onboarding=true')).toBe(
      'intent://app.postra.co.uk/launches?onboarding=true#Intent;scheme=https;package=com.android.chrome;' +
        'S.browser_fallback_url=https%3A%2F%2Fapp.postra.co.uk%2Flaunches%3Fonboarding%3Dtrue;end'
    );
  });

  it('is not made for anything but an https page', () => {
    expect(chromeIntentUrl('http://localhost:4200/launches')).toBeNull();
    expect(chromeIntentUrl('javascript:alert(1)')).toBeNull();
    expect(chromeIntentUrl('not a url')).toBeNull();
  });
});
