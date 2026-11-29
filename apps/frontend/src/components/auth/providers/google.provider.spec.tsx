/**
 * @jest-environment jsdom
 */
// The sign-up page from an advert opens inside the Facebook or Instagram app.
// There the Google button had given way to a note saying Google sign-in "does
// not work inside this app", on the strength of Google's policy on embedded
// webviews alone. Measured on an iPhone on 29 Nov 2026: in Instagram's own
// browser Google answers our sign-in link with its normal "Sign in to continue
// to postra.co.uk" page, not 403 disallowed_useragent. Every browser shows the
// Google button again; nothing tells a visitor that sign-in is broken.
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({ useFetch: () => jest.fn() }));
jest.mock('@gitroom/react/toaster/toaster', () => ({ useToaster: () => ({ show: jest.fn() }) }));

import { render, screen, cleanup } from '@testing-library/react';
import { GoogleProvider } from './google.provider';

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
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const as = (userAgent: string) =>
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });

afterEach(cleanup);

describe('GoogleProvider', () => {
  it.each(Object.keys(UA) as (keyof typeof UA)[])(
    'in %s shows the Google button and no note that sign-in does not work',
    async (name) => {
      as(UA[name]);
      render(<GoogleProvider />);
      // After hydration too: the old note replaced the button only then.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeTruthy();
      expect(screen.queryByRole('note')).toBeNull();
      expect(document.body.textContent).not.toMatch(/does not work/i);
    }
  );
});
