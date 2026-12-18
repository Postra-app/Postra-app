/**
 * @jest-environment jsdom
 */
import { dateTimeFormat } from './isuscitizen.utils';

// The post window wrote "17/12/2026" while the calendar next to it wrote
// "17.12.2026" (Polish walk-through, 2026-12-17).
describe('the date in the post window', () => {
  beforeEach(() => {
    localStorage.removeItem('isUS');
    // a browser in the UK; jsdom says en-US
    Object.defineProperty(window.navigator, 'language', { value: 'en-GB', configurable: true });
  });

  it('is written the Polish way in Polish', () => {
    expect(dateTimeFormat('pl')).toBe('DD.MM.YYYY HH:mm');
  });

  it('stays day first in British English, and month first for the US', () => {
    expect(dateTimeFormat('en')).toBe('DD/MM/YYYY HH:mm');
    localStorage.setItem('isUS', 'US');
    expect(dateTimeFormat('pl')).toBe('MM/DD/YYYY hh:mm A');
  });
});
