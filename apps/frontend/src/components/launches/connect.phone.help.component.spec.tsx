/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://app.postra.co.uk/launches"}
 */
// Somebody who adds a channel on a phone inside the browser of another app
// (Instagram, Facebook, TikTok) is asked for a password they do not know.
// The dialog now says where it works without one.
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string, values?: Record<string, string>) =>
    text.replace(/{{(\w+)}}/g, (_m, k) => values?.[k] ?? ''),
}));
const mockReport = jest.fn();
jest.mock('@gitroom/react/helpers/report.feature', () => ({
  reportFeature: (...args: unknown[]) => mockReport(...args),
}));
const mockCopy = jest.fn();
jest.mock('copy-to-clipboard', () => ({
  __esModule: true,
  default: (text: string) => mockCopy(text),
}));

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConnectPhoneHelp } from './connect.phone.help.component';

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
const as = (userAgent: string) =>
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });

afterEach(() => {
  cleanup();
  mockReport.mockClear();
  mockCopy.mockClear();
});

describe('ConnectPhoneHelp', () => {
  it('shows nothing on a computer', () => {
    as(UA.chromeMac);
    render(<ConnectPhoneHelp />);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('inside the Instagram app on an iPhone: Safari, by copying the link', () => {
    as(UA.instagramIos);
    render(<ConnectPhoneHelp />);
    expect(screen.getByTestId('connect-phone-help-title').textContent).toBe(
      'Open Postra in Safari first'
    );
    // A page cannot open Safari itself, so there is no such button.
    expect(screen.queryByTestId('connect-phone-help-chrome')).toBeNull();
    fireEvent.click(screen.getByTestId('connect-phone-help-copy'));
    expect(mockCopy).toHaveBeenCalledWith(window.location.href);
    expect(screen.getByTestId('connect-phone-help-copy').textContent).toBe('Link copied');
    expect(mockReport).toHaveBeenCalledWith('channels.add.browser', 'ok', { code: 'copy_link' });
  });

  it('inside the Facebook app on Android: one button that opens Chrome', () => {
    as(UA.facebookAndroid);
    render(<ConnectPhoneHelp />);
    expect(screen.getByTestId('connect-phone-help-title').textContent).toBe(
      'Open Postra in Chrome first'
    );
    const link = screen.getByTestId('connect-phone-help-chrome');
    expect(link.getAttribute('href')).toBe(
      'intent://app.postra.co.uk/launches#Intent;scheme=https;package=com.android.chrome;' +
        'S.browser_fallback_url=https%3A%2F%2Fapp.postra.co.uk%2Flaunches;end'
    );
    fireEvent.click(link);
    expect(mockReport).toHaveBeenCalledWith('channels.add.browser', 'ok', { code: 'open_chrome' });
  });

  it.each(['safariIos', 'chromeAndroid'] as const)(
    'in the phone own browser (%s): only where a forgotten password is reset',
    (name) => {
      as(UA[name]);
      render(<ConnectPhoneHelp />);
      expect(screen.queryByTestId('connect-phone-help-title')).toBeNull();
      expect(screen.getByTestId('connect-phone-help-password').textContent).toBe(
        "Forgot your password? Reset it in that platform's app on this phone first, then come back and connect."
      );
    }
  );

  it('names the Android app only on Android', () => {
    as(UA.chromeAndroid);
    render(<ConnectPhoneHelp />);
    expect(screen.getByTestId('connect-phone-help-app').getAttribute('href')).toBe(
      'https://play.google.com/store/apps/details?id=uk.co.postra.app'
    );
    cleanup();
    as(UA.safariIos);
    render(<ConnectPhoneHelp />);
    expect(screen.queryByTestId('connect-phone-help-app')).toBeNull();
  });
});
