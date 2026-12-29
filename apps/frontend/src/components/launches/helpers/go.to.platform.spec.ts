/** @jest-environment jsdom */
import { AFTER_TAP_MS, goToPlatform } from './go.to.platform';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
const URL = 'https://www.instagram.com/oauth/authorize/?state=1';

const on = (userAgent: string, maxTouchPoints: number) => {
  Object.defineProperty(navigator, 'userAgent', {
    value: userAgent,
    configurable: true,
  });
  Object.defineProperty(navigator, 'maxTouchPoints', {
    value: maxTouchPoints,
    configurable: true,
  });
};

describe('goToPlatform', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    ['Instagram on an iPhone', 'instagram-standalone', IPHONE, 5],
    ['Threads on an iPhone', 'threads', IPHONE, 5],
    ['Instagram on an iPad', 'instagram-standalone', MAC, 5],
  ])('%s: leaves more than a second after the tap', (_n, id, agent, touch) => {
    on(agent, touch);
    const open = jest.fn();
    goToPlatform(id, URL, open);
    jest.advanceTimersByTime(1_000);
    expect(open).not.toHaveBeenCalled();
    jest.advanceTimersByTime(AFTER_TAP_MS - 1_000);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(URL);
  });

  it.each([
    ['Instagram on a Mac', 'instagram-standalone', MAC, 0],
    ['Facebook on an iPhone', 'facebook', IPHONE, 5],
  ])('%s: leaves at once', (_n, id, agent, touch) => {
    on(agent, touch);
    const open = jest.fn();
    goToPlatform(id, URL, open);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
