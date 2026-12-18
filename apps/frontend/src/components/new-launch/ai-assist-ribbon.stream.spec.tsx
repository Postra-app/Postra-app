/**
 * @jest-environment jsdom
 */
import { TextDecoder, TextEncoder } from 'util';
import { ReadableStream } from 'stream/web';
Object.assign(globalThis, { TextEncoder, TextDecoder, ReadableStream });

const fetchMock = jest.fn();
const toast = jest.fn();
jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({ useFetch: () => fetchMock }));
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string, vars?: Record<string, unknown>) =>
    vars ? text.replace(/{{(\w+)}}/g, (_m, k) => String(vars[k])) : text,
}));
jest.mock('@gitroom/react/toaster/toaster', () => ({ useToaster: () => ({ show: toast }) }));
jest.mock('@gitroom/frontend/components/ai/use-ai-error', () => ({ useAiError: () => jest.fn() }));
jest.mock('@gitroom/frontend/components/ai/use-ai-unlock', () => ({
  useAiGate: () => () => false,
  AiLockBadge: () => null,
}));

import { act, fireEvent, render, screen } from '@testing-library/react';
import { AiAssistRibbon } from './ai-assist-ribbon';

const CONTENT = '<p>Our seeded sourdough is back on the shelf from eight tomorrow morning.</p>';

// A stream the test feeds piece by piece, as the server would.
const controlled = () => {
  let push!: (text: string) => void;
  let end!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const enc = new TextEncoder();
      push = (text) => c.enqueue(enc.encode(text));
      end = () => c.close();
    },
  });
  return { body, push, end };
};

describe('the AI ribbon while the model writes', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    toast.mockReset();
  });

  it('shows the text as it arrives, then the preview to apply', async () => {
    const s = controlled();
    fetchMock.mockResolvedValue({ ok: true, body: s.body });
    render(<AiAssistRibbon content={CONTENT} platform="bluesky" onReplace={jest.fn()} />);

    await act(async () => {
      fireEvent.click(screen.getByText('Shorten'));
    });
    expect(fetchMock).toHaveBeenCalledWith('/media/ai-edit/stream', expect.objectContaining({ method: 'POST' }));

    await act(async () => {
      s.push('data: {"text":"Seeded sourdough"}\n\n');
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByTestId('ai-edit-writing').textContent).toContain('Seeded sourdough');

    await act(async () => {
      s.push('data: {"text":"Seeded sourdough is back"}\n\n');
      s.push('data: {"done":true,"text":"Seeded sourdough is back from 8."}\n\n');
      s.end();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByTestId('ai-edit-writing')).toBeNull();
    expect(screen.getByText('Apply')).toBeTruthy();
    expect(toast).not.toHaveBeenCalled();
  });

  it('says so when the model fails after it started', async () => {
    const s = controlled();
    fetchMock.mockResolvedValue({ ok: true, body: s.body });
    render(<AiAssistRibbon content={CONTENT} platform="bluesky" onReplace={jest.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByText('Shorten'));
    });
    await act(async () => {
      s.push('data: {"text":"Seeded"}\n\ndata: {"error":"AI is unavailable right now."}\n\n');
      s.end();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(toast).toHaveBeenCalledWith('AI is unavailable right now.', 'warning');
    expect(screen.queryByTestId('ai-edit-writing')).toBeNull();
    expect(screen.queryByText('Apply')).toBeNull();
  });
});
