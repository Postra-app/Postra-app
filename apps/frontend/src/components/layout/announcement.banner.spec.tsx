/**
 * @jest-environment jsdom
 */
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => jest.fn(),
}));
let signedIn = 'user-a';
jest.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({ id: signedIn, isSuperAdmin: false }),
}));
const openModal = jest.fn();
jest.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({ openModal }),
}));
jest.mock('@gitroom/frontend/components/ui/button', () => ({
  Button: () => null,
}));
jest.mock('@gitroom/react/helpers/delete.dialog', () => ({
  deleteDialog: jest.fn(),
}));
jest.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: jest.fn() }),
}));
jest.mock('@gitroom/frontend/components/layout/set.timezone', () => ({
  getTimezone: () => 'Europe/London',
}));
let live: unknown[] = [];
jest.mock('swr', () => ({
  __esModule: true,
  default: () => ({ data: live, mutate: jest.fn() }),
}));

import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { AnnouncementBanner } from './announcement.banner';

const news = (id: string, title: string) => ({
  id,
  title,
  description: `${title} in full.`,
  color: 'INFO',
  createdAt: '2026-12-20T15:58:25.736Z',
});
const warning = {
  ...news('maintenance', 'Planned maintenance tonight'),
  color: 'WARNING',
};

beforeEach(() => {
  window.localStorage.clear();
  openModal.mockClear();
  signedIn = 'user-a';
});
afterEach(cleanup);

// News stayed above every page until its end date: there was nothing to close
// it with, and having read it changed nothing.
describe('the announcement banner', () => {
  it('closes from the cross and stays closed on the next visit', () => {
    live = [news('style', 'New: AI can write in your style'), news('split', 'Post too long?')];
    render(<AnnouncementBanner />);
    expect(screen.getByRole('button', { name: /New: AI can write in your style/ }).textContent).toContain('(+1 more)');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('button', { name: /New: AI can write in your style/ })).toBeNull();
    expect(openModal).not.toHaveBeenCalled();

    // The next page load: the same announcements come from the server again.
    cleanup();
    render(<AnnouncementBanner />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('counts as read once it has been opened', () => {
    live = [news('style', 'New: AI can write in your style'), news('split', 'Post too long?')];
    render(<AnnouncementBanner />);
    fireEvent.click(screen.getByRole('button', { name: /New: AI can write in your style/ }));

    expect(openModal).toHaveBeenCalledTimes(1);
    expect(openModal.mock.calls[0][0].title).toBe('New: AI can write in your style');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows a new announcement after an older one was closed, without the old one', () => {
    live = [news('split', 'Post too long?')];
    render(<AnnouncementBanner />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    cleanup();

    live = [news('style', 'New: AI can write in your style'), news('split', 'Post too long?')];
    render(<AnnouncementBanner />);
    const banner = screen.getByRole('button', { name: /New: AI can write in your style/ });
    expect(banner.textContent).not.toContain('more');
  });

  // Maintenance or an outage is still going on after it has been read.
  it('keeps a warning until it ends: no cross, and opening it leaves it there', () => {
    live = [warning, news('split', 'Post too long?')];
    render(<AnnouncementBanner />);
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();

    const banner = screen.getByRole('button', { name: /Planned maintenance tonight/ });
    expect(banner.textContent).toContain('(+1 more)');
    fireEvent.click(banner);

    // The news behind it has been read; the warning stays, now on its own.
    const after = screen.getByRole('button', { name: /Planned maintenance tonight/ });
    expect(after.textContent).not.toContain('more');
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('is remembered per person: somebody else in the same browser still gets it', () => {
    live = [news('style', 'New: AI can write in your style')];
    render(<AnnouncementBanner />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    cleanup();

    signedIn = 'user-b';
    render(<AnnouncementBanner />);
    expect(screen.getByRole('button', { name: /New: AI can write in your style/ })).toBeTruthy();

    cleanup();
    signedIn = 'user-a';
    render(<AnnouncementBanner />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  // Site data blocked: reading `window.localStorage` itself throws.
  it('shows and closes in a browser that refuses access to its storage', () => {
    const blocked = jest.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    live = [news('style', 'New: AI can write in your style')];
    render(<AnnouncementBanner />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('button')).toBeNull();
    blocked.mockRestore();
  });

  it('still closes for this visit when the browser refuses to store anything', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    live = [news('style', 'New: AI can write in your style')];
    render(<AnnouncementBanner />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('button')).toBeNull();
    setItem.mockRestore();
  });
});
