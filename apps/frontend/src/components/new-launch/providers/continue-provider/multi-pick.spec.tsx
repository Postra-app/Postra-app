/**
 * @jest-environment jsdom
 */
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/frontend/components/launches/helpers/use.custom.provider.function', () => ({
  useCustomProviderFunction: () => ({ get: jest.fn() }),
}));
jest.mock('@gitroom/frontend/components/ui/button', () => ({
  Button: ({ children, disabled, onClick }: any) => (
    <button disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
}));

import { render, cleanup, fireEvent } from '@testing-library/react';
import { LinkedinContinue } from './linkedin/linkedin.continue';
import { YoutubeContinue } from './youtube/youtube.continue';

afterEach(cleanup);

// One LinkedIn (or Facebook, Google Business) login can manage several pages;
// picking one per login meant signing in again for every page.
const pages = [
  { id: 'o1', pageId: 'o1', username: 'a', name: 'Alpha' },
  { id: 'o2', pageId: 'o2', username: 'b', name: 'Bravo' },
  { id: 'o3', pageId: 'o3', username: 'c', name: 'Charlie' },
];
const tile = (getByText: any, name: string) =>
  getByText(name).closest('[aria-selected]') as HTMLElement;

describe('the page picker with several pages', () => {
  it('saves every picked page in one request', async () => {
    const onSave = jest.fn(async () => undefined);
    const { getByText } = render(
      <LinkedinContinue onSave={onSave} initialData={pages} allowMultiple />
    );
    expect(getByText('Select LinkedIn Page(s):')).toBeTruthy();
    fireEvent.click(tile(getByText, 'Alpha'));
    fireEvent.click(tile(getByText, 'Charlie'));
    fireEvent.click(getByText('Save'));
    await Promise.resolve();
    expect(onSave).toHaveBeenCalledWith({
      pages: [{ page: 'o1' }, { page: 'o3' }],
    });
  });

  it('stops at the free slots, but a page that is already a channel takes none', () => {
    const { getByText } = render(
      <LinkedinContinue
        onSave={jest.fn()}
        initialData={pages}
        allowMultiple
        maxNew={1}
        connectedIds={['o3']}
      />
    );
    fireEvent.click(tile(getByText, 'Alpha'));
    expect(tile(getByText, 'Bravo').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(tile(getByText, 'Bravo'));
    expect(tile(getByText, 'Bravo').getAttribute('aria-selected')).toBe('false');
    fireEvent.click(tile(getByText, 'Charlie'));
    expect(tile(getByText, 'Charlie').getAttribute('aria-selected')).toBe('true');
    // Unpicking frees the slot again.
    fireEvent.click(tile(getByText, 'Alpha'));
    expect(tile(getByText, 'Bravo').getAttribute('aria-disabled')).toBeNull();
  });

  it('without allowMultiple it stays one page, saved as before', async () => {
    const onSave = jest.fn(async () => undefined);
    const { getByText } = render(
      <LinkedinContinue onSave={onSave} initialData={pages} />
    );
    fireEvent.click(tile(getByText, 'Alpha'));
    fireEvent.click(tile(getByText, 'Bravo'));
    fireEvent.click(getByText('Save'));
    await Promise.resolve();
    expect(onSave).toHaveBeenCalledWith({ page: 'o2' });
  });

  it('a provider without multi-add ignores allowMultiple', async () => {
    const onSave = jest.fn(async () => undefined);
    const channels = [
      { id: 'y1', name: 'One', username: 'one', picture: '' },
      { id: 'y2', name: 'Two', username: 'two', picture: '' },
    ];
    const { getByText } = render(
      <YoutubeContinue onSave={onSave} initialData={channels} allowMultiple />
    );
    fireEvent.click(tile(getByText, 'One'));
    fireEvent.click(tile(getByText, 'Two'));
    fireEvent.click(getByText('Save'));
    await Promise.resolve();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('pages');
  });
});
