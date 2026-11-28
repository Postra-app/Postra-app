/**
 * @jest-environment jsdom
 */
// Google refuses sign-in inside the browsers of the Facebook and Instagram
// apps (403 disallowed_useragent), where our adverts open the sign-up page.
// There the Google button gave way to a note that says where Google works.
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({ useFetch: () => jest.fn() }));
jest.mock('@gitroom/react/toaster/toaster', () => ({ useToaster: () => ({ show: jest.fn() }) }));

import { render, screen, cleanup } from '@testing-library/react';
import { GoogleProvider } from './google.provider';
import { isInAppBrowser } from './in.app.browser';

const UA = {
  facebookIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0.0.0;FBBV/1;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/18.1]',
  instagramIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0.0 (iPhone15,2; iOS 18_1; en_GB; en; scale=3.00; 1179x2556; 0)',
  facebookAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.0;]',
  tiktokAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 musical_ly_2023800030 BytedanceWebview/d8a21c6',
  safariIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const as = (userAgent: string) =>
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });

afterEach(cleanup);

describe('isInAppBrowser', () => {
  it.each(['facebookIos', 'instagramIos', 'facebookAndroid', 'tiktokAndroid'] as const)(
    'knows the %s browser',
    (name) => expect(isInAppBrowser(UA[name])).toBe(true)
  );
  it.each(['safariIos', 'chromeAndroid', 'chromeMac'] as const)(
    'leaves %s alone',
    (name) => expect(isInAppBrowser(UA[name])).toBe(false)
  );
});

describe('GoogleProvider', () => {
  it('inside the Instagram app tells where Google works instead of the button', async () => {
    as(UA.instagramIos);
    render(<GoogleProvider />);
    expect((await screen.findByRole('note')).textContent).toMatch(/Open this page in Safari or Chrome/);
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy Link' })).toBeTruthy();
  });

  it('shows the whole address, query included, for when the clipboard is refused', async () => {
    as(UA.instagramIos);
    window.history.pushState({}, '', '/auth/register?invite=abc&region=uk&utm_source=facebook');
    render(<GoogleProvider />);
    const note = await screen.findByRole('note');
    expect(note.textContent).toContain('/auth/register?invite=abc&region=uk&utm_source=facebook');
  });

  it('in Safari shows the Google button', () => {
    as(UA.safariIos);
    render(<GoogleProvider />);
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });
});
