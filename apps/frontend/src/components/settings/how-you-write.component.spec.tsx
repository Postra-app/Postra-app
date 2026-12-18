/**
 * @jest-environment jsdom
 */
const calls: { method: string; url: string; body?: any }[] = [];
let answer: (url: string, method: string, body: any) => Promise<Response>;
const fakeFetch = (url: string, init: any = {}) => {
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  calls.push({ method, url, body });
  return answer(url, method, body);
};
jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({ useFetch: () => fakeFetch }));
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/react/toaster/toaster', () => ({ useToaster: () => ({ show: jest.fn() }) }));
jest.mock('@gitroom/frontend/components/ui/card', () => ({
  Card: ({ children }: any) => <div>{children}</div>,
}));
jest.mock('@gitroom/frontend/components/ui/button', () => ({
  Button: ({ children, onClick }: any) => <button onClick={onClick}>{children}</button>,
}));

import React from 'react';
import { SWRConfig } from 'swr';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { HowYouWriteComponent, WritingStyle } from './how-you-write.component';

const filled: WritingStyle = {
  notes: 'A bakery in Bath.',
  samples: [],
  fileName: null,
  fileChars: 0,
  style: 'You write short.',
  updatedAt: '2026-12-18T08:00:00.000Z',
};
// jsdom has no Response
const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as unknown as Response;
const json = (value: unknown) => Promise.resolve(ok(value));

const page = () =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <HowYouWriteComponent />
    </SWRConfig>
  );

afterEach(() => {
  cleanup();
  calls.length = 0;
});

describe('How you write, while the person is still typing', () => {
  it('keeps what was typed after a save went out', async () => {
    let release!: () => void;
    answer = (_url, method, body) =>
      method === 'PUT'
        ? new Promise((resolve) => {
            release = () => resolve(ok({ ...filled, ...body }));
          })
        : json(filled);
    const { findByDisplayValue, getByLabelText } = page();
    await findByDisplayValue('You write short.');
    const field = getByLabelText('Your style') as HTMLTextAreaElement;

    fireEvent.change(field, { target: { value: 'You write short and warm.' } });
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true), { timeout: 2000 });
    // typed on while the save was on its way
    fireEvent.change(field, { target: { value: 'You write short and warm, with one question.' } });
    await act(async () => release());

    expect(field.value).toBe('You write short and warm, with one question.');
  });

  it('does not save the style again after it was deleted', async () => {
    answer = (_url, method, body) =>
      method === 'DELETE'
        ? json({ notes: '', samples: [], fileName: null, fileChars: 0, style: '', updatedAt: null })
        : method === 'PUT'
        ? json({ ...filled, ...body })
        : json(filled);
    const { findByDisplayValue, getByLabelText, getByText } = page();
    await findByDisplayValue('You write short.');

    fireEvent.change(getByLabelText('Your style'), { target: { value: 'You write long.' } });
    fireEvent.click(getByText('Delete my style'));
    await act(async () => {
      fireEvent.click(getByText('Delete'));
    });
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const deleted = calls.findIndex((c) => c.method === 'DELETE' && c.url === '/brand-kit/style');
    expect(deleted).toBeGreaterThan(-1);
    expect(calls.slice(deleted).filter((c) => c.method === 'PUT')).toEqual([]);
  });
});
