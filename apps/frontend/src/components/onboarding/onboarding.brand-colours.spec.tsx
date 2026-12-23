/**
 * @jest-environment jsdom
 */
// A new account asked for its brand colours "without the manual work". The
// profile picture of the first connected channel is, for a business, its
// logo: the welcome window reads the colours from it and offers them with one
// button. Nothing is saved until the person says so.
let kit: Record<string, unknown> | null = null;
let kitStatus = 200;
let palette: { primaryColor: string; secondaryColor: string; textColor: string } | null = {
  primaryColor: '#e11d48',
  secondaryColor: '#111827',
  textColor: '#ffffff',
};
let channels: Array<Record<string, unknown>> = [];
const saved: Array<Record<string, unknown>> = [];
const readImageColors = jest.fn(async () => palette);

const fetchMock = jest.fn(async (path: string, init?: { method?: string; body?: string }) => {
  if (path === '/brand-kit' && init?.method === 'PUT') {
    saved.push(JSON.parse(init.body || '{}'));
    return { ok: true, text: async () => '{}' };
  }
  if (path === '/brand-kit') {
    return {
      ok: kitStatus === 200,
      status: kitStatus,
      text: async () => (kit ? JSON.stringify(kit) : ''),
    };
  }
  return { ok: true, json: async () => ({}) };
});

jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
jest.mock('swr', () => ({
  __esModule: true,
  default: (key: string) =>
    key === '/integrations/list' ? { data: channels } : { data: undefined },
}));
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/react/helpers/safe.image', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@gitroom/frontend/components/launches/add.provider.component', () => ({
  AddProviderComponent: () => null,
}));
jest.mock('@gitroom/frontend/components/design-editor/utils/brand-colors', () => ({
  ...jest.requireActual('@gitroom/frontend/components/design-editor/utils/brand-colors'),
  readImageColors: (src: string) => readImageColors(src),
}));

import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { OnboardingModal } from './onboarding.modal';

const channel = { id: 'c1', identifier: 'instagram', name: 'Bakery', picture: 'https://cdn.example.com/a.png' };
const open = async () => {
  await act(async () => {
    render(<OnboardingModal onClose={jest.fn()} />);
  });
};

beforeEach(() => {
  kit = null;
  kitStatus = 200;
  palette = { primaryColor: '#e11d48', secondaryColor: '#111827', textColor: '#ffffff' };
  channels = [channel];
  saved.length = 0;
  readImageColors.mockClear();
  fetchMock.mockClear();
});
afterEach(cleanup);

describe('brand colours in the welcome window', () => {
  it('offers the colours of the first channel picture and saves them on one click', async () => {
    await open();
    const button = await screen.findByRole('button', { name: 'Use these colours' });
    expect(readImageColors).toHaveBeenCalledWith('https://cdn.example.com/a.png');
    expect(screen.getByTestId('brand-colour-primaryColor').getAttribute('title')).toBe('#e11d48');
    expect(saved).toEqual([]);

    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() =>
      expect(saved).toEqual([
        { primaryColor: '#e11d48', secondaryColor: '#111827', textColor: '#ffffff' },
      ])
    );
    expect(screen.queryByRole('button', { name: 'Use these colours' })).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Brand Kit');
  });

  it('also offers them when a kit exists but still has the starting colours', async () => {
    kit = { primaryColor: '#38bdf8', secondaryColor: '#0a0e1a', textColor: '#ffffff', style: 'Short.' };
    await open();
    expect(await screen.findByRole('button', { name: 'Use these colours' })).toBeTruthy();
  });

  it('says nothing when the brand already has its own colours', async () => {
    kit = { primaryColor: '#16a34a', secondaryColor: '#0a0e1a', textColor: '#ffffff' };
    await open();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/brand-kit'));
    expect(screen.queryByRole('button', { name: 'Use these colours' })).toBeNull();
    expect(readImageColors).not.toHaveBeenCalled();
  });

  it('says nothing before a channel is connected', async () => {
    channels = [];
    await open();
    expect(screen.queryByRole('button', { name: 'Use these colours' })).toBeNull();
    expect(readImageColors).not.toHaveBeenCalled();
  });

  it('says nothing when the picture has no colour to speak of (a grey photo)', async () => {
    palette = { primaryColor: '#8a8a8a', secondaryColor: '#111111', textColor: '#ffffff' };
    await open();
    await waitFor(() => expect(readImageColors).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Use these colours' })).toBeNull();
  });

  it('says nothing when the picture cannot be read or the kit cannot be loaded', async () => {
    readImageColors.mockRejectedValueOnce(new Error('tainted canvas'));
    await open();
    await waitFor(() => expect(readImageColors).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Use these colours' })).toBeNull();

    cleanup();
    readImageColors.mockClear();
    kitStatus = 500;
    await open();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/brand-kit'));
    expect(screen.queryByRole('button', { name: 'Use these colours' })).toBeNull();
    expect(readImageColors).not.toHaveBeenCalled();
  });

  // Another channel can take the first place while the window is open
  // (Telegram and Bluesky connect without leaving the page).
  it('drops the offer when the picture changes to one with no colour', async () => {
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<OnboardingModal onClose={jest.fn()} />);
    });
    await screen.findByRole('button', { name: 'Use these colours' });

    palette = { primaryColor: '#8a8a8a', secondaryColor: '#111111', textColor: '#ffffff' };
    channels = [{ ...channel, id: 'c0', picture: 'https://cdn.example.com/grey.png' }];
    await act(async () => {
      view!.rerender(<OnboardingModal onClose={jest.fn()} />);
    });
    await waitFor(() =>
      expect(readImageColors).toHaveBeenCalledWith('https://cdn.example.com/grey.png')
    );
    expect(screen.queryByRole('button', { name: 'Use these colours' })).toBeNull();
  });

  it('keeps the offer and says so when saving fails', async () => {
    await open();
    const button = await screen.findByRole('button', { name: 'Use these colours' });
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 500, text: async () => '' }));
    await act(async () => {
      fireEvent.click(button);
    });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use these colours' })).toBeTruthy();
  });
});
