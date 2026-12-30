/**
 * @jest-environment jsdom
 */
const reportFeature = jest.fn();
jest.mock('@gitroom/react/helpers/report.feature', () => {
  const actual = jest.requireActual('@gitroom/react/helpers/report.feature');
  return {
    ...actual,
    reportErrorShown: (page: string, reason?: string) =>
      reportFeature('ui.error.shown', page, reason),
    reportMessageShown: (page: string, reason: string) =>
      reportFeature('ui.message.shown', page, reason),
  };
});
jest.mock('next/navigation', () => ({ usePathname: () => '/studio' }));

import React from 'react';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { act, cleanup, render } from '@testing-library/react';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { rememberText } from '@gitroom/react/helpers/message.reason';
import { useAlertsShown } from './feature.reporter';

const Page = ({ children }: { children?: React.ReactNode }) => {
  useAlertsShown();
  return <div>{children}</div>;
};
const settle = () => act(async () => void (await Promise.resolve()));

beforeEach(() => {
  reportFeature.mockClear();
  window.history.pushState({}, '', '/studio');
  rememberText('ai_generate_failed', 'AI generation failed. Try again.');
  rememberText('image_saved', 'Image saved to your library');
});
afterEach(cleanup);

describe('a toast says which message it was', () => {
  const show = (...args: Parameters<ReturnType<typeof useToaster>['show']>) => {
    const Caller = () => {
      const toaster = useToaster();
      React.useEffect(() => toaster.show(...args), [toaster]);
      return <></>;
    };
    render(<Caller />);
  };

  it('a warning, without its call site giving a reason', () => {
    show('AI generation failed. Try again.', 'warning');
    expect(reportFeature.mock.calls).toContainEqual([
      'ui.error.shown',
      '/studio',
      'ai_generate_failed',
    ]);
  });

  it('a reason of the caller wins', () => {
    show('AI generation failed. Try again.', 'warning', 'studio.empty');
    expect(reportFeature.mock.calls[0][2]).toBe('studio.empty');
  });

  it('a success is recorded as one, not as an error', () => {
    show('Image saved to your library', 'success');
    expect(reportFeature.mock.calls[0]).toEqual([
      'ui.message.shown',
      '/studio',
      'image_saved',
    ]);
  });
});

describe('an error inside the page is reported like a toast', () => {
  const alert = <p role="alert">AI generation failed. Try again.</p>;
  const reported = ['ui.error.shown', '/studio', 'alert.ai_generate_failed'];

  it('when it appears, once', async () => {
    const { rerender } = render(<Page />);
    rerender(<Page>{alert}</Page>);
    await settle();
    rerender(<Page />);
    rerender(<Page>{alert}</Page>);
    await settle();
    expect(reportFeature.mock.calls).toEqual([reported]);
  });

  it('when an empty alert gets its text', async () => {
    const { rerender } = render(
      <Page>
        <p role="alert">{''}</p>
      </Page>
    );
    await settle();
    expect(reportFeature).not.toHaveBeenCalled();
    rerender(
      <Page>
        <p role="alert">AI generation failed. Try again.</p>
      </Page>
    );
    await settle();
    expect(reportFeature.mock.calls).toEqual([reported]);
  });

  it('when it came with the page', async () => {
    render(<Page>{alert}</Page>);
    await settle();
    expect(reportFeature.mock.calls).toEqual([reported]);
  });

  it('when the text of the same alert changes', async () => {
    rememberText('upload_failed', 'Image upload failed');
    const { rerender } = render(<Page>{alert}</Page>);
    await settle();
    rerender(
      <Page>
        <p role="alert">Image upload failed</p>
      </Page>
    );
    await settle();
    expect(reportFeature.mock.calls.map((call) => call[2])).toEqual([
      'alert.ai_generate_failed',
      'alert.upload_failed',
    ]);
  });

  it('not for a standing notice, and not on a page without an account', async () => {
    const { rerender } = render(<Page />);
    rerender(
      <Page>
        <div data-not-an-error="">{alert}</div>
      </Page>
    );
    await settle();
    window.history.pushState({}, '', '/auth/login');
    rerender(<Page>{alert}</Page>);
    await settle();
    expect(reportFeature).not.toHaveBeenCalled();
  });
});

// A message with neither a translated text nor a reason would be recorded as
// "no_key": the gap this was built to close.
it('every message in the code can be named', () => {
  const root = join(__dirname, '..');
  const unnamed: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        // The admin panel is ours: nobody else sees its messages.
        if (entry.name !== 'admin') visit(path);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || /\.spec\./.test(entry.name)) continue;
      const code = readFileSync(path, 'utf8');
      for (const call of code.matchAll(/\btoast(?:er)?\.show\(\s*(['"`])/g)) {
        let end = call.index! + call[0].indexOf('(') + 1;
        for (let depth = 1; depth && end < code.length; end += 1) {
          if ('(['.includes(code[end])) depth += 1;
          if (')]'.includes(code[end])) depth -= 1;
        }
        const args = code.slice(call.index!, end);
        if (/\bt\(/.test(args)) continue;
        // A reason of the caller: a word of ours, or the code of the check.
        if (/'(?:warning|success)',\s*(?:'[\w.]+'|[\w.]+\.code\b)/.test(args)) {
          continue;
        }
        unnamed.push(`${path.slice(root.length + 1)}: ${args.slice(0, 80)}`);
      }
    }
  };
  visit(root);
  expect(unnamed).toEqual([]);
});
