import {
  browserKind,
  isInAppBrowser,
} from '@gitroom/nestjs-libraries/feature-events/browser.kind';

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)';

describe('browserKind', () => {
  it.each([
    [`${IOS} Version/27.2 Mobile/15E148 Safari/604.1`, 'ios:safari'],
    [`${IOS} CriOS/158.0.0.0 Mobile/15E148 Safari/604.1`, 'ios:chrome'],
    [`${ANDROID} Chrome/158.0.0.0 Mobile Safari/537.36`, 'android:chrome'],
    [`${ANDROID} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, 'android:samsung'],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
      'desktop:chrome',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0',
      'desktop:edge',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
      'desktop:safari',
    ],
  ])('names a regular browser: %s', (ua, kind) => {
    expect(browserKind(ua)).toBe(kind);
    expect(isInAppBrowser(kind)).toBe(false);
  });

  it.each([
    [`${IOS} Mobile/15E148 Instagram 410.0.0.26.115 (iPhone17,1; iOS 18_7; en_GB)`, 'ios:in-app-instagram'],
    [`${IOS} Mobile/22H20 [FBAN/FBIOS;FBAV/540.0.0.38.107;FBBV/1]`, 'ios:in-app-facebook'],
    [
      `${ANDROID} Version/4.0 Chrome/158.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/540.0.0.1;]`,
      'android:in-app-facebook',
    ],
    [`${IOS} Mobile/15E148 musical_ly_40.1.0 JsSdk/2.0 BytedanceWebview/d8a21c6`, 'ios:in-app-tiktok'],
    [`${ANDROID} Version/4.0 Chrome/158.0.0.0 Mobile Safari/537.36 LinkedInApp`, 'android:in-app-linkedin'],
    // A WebView of an app that adds no name of its own.
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/158.0.0.0 Mobile Safari/537.36', 'android:in-app-other'],
    [`${IOS} Mobile/15E148`, 'ios:in-app-other'],
  ])('names a browser built into another app: %s', (ua, kind) => {
    expect(browserKind(ua)).toBe(kind);
    expect(isInAppBrowser(kind)).toBe(true);
  });

  it('names the phone app by its system, whatever the User-Agent says', () => {
    expect(browserKind('okhttp/4.12.0', 'mobile')).toBe('android:app');
    expect(browserKind('Postra/21 CFNetwork/3860.100.1 Darwin/25.0.0', 'mobile')).toBe('ios:app');
    expect(browserKind(undefined, 'mobile')).toBe('other:app');
  });

  it('keeps a label only, never the User-Agent', () => {
    expect(browserKind(undefined)).toBeUndefined();
    expect(browserKind('')).toBeUndefined();
    expect(browserKind('curl/8.7.1')).toBe('other:other');
    expect(browserKind(['a', 'b'])).toBeUndefined();
    for (const ua of [`${IOS} Safari/604.1 <script>`, 'x'.repeat(5000)]) {
      expect(browserKind(ua)).toMatch(/^[a-z]+:[a-z-]+$/);
    }
  });
});
