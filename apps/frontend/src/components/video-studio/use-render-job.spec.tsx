/** @jest-environment jsdom */
const reportFeature = jest.fn();
jest.mock('@gitroom/react/helpers/report.feature', () => ({
  ...jest.requireActual('@gitroom/react/helpers/report.feature'),
  reportFeature: (...args: unknown[]) => reportFeature(...args),
}));
jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));

import { act, renderHook } from '@testing-library/react';
import { useRenderJob } from './use-render-job';

const seen = () =>
  reportFeature.mock.calls.map(([feature, outcome, extra]) => [
    feature,
    outcome,
    extra.code,
  ]);
const START = ['studio.start', 'ok', 'studio.video.trim'];

beforeEach(() => reportFeature.mockClear());

describe('useRenderJob', () => {
  it('reports a render that finished', async () => {
    const { result } = renderHook(() => useRenderJob('studio.video.trim'));
    await act(async () => {
      await result.current.run(async () => 'clip');
    });
    expect(seen()).toEqual([START, ['studio.video.trim', 'ok', undefined]]);
  });

  it('reports a render the customer called off as not a failure', async () => {
    const { result } = renderHook(() => useRenderJob('studio.video.trim'));
    await act(async () => {
      const running = result.current.run(
        (signal) =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () =>
              reject(new DOMException('stop', 'AbortError'))
            )
          )
      );
      result.current.cancel();
      await running;
    });
    expect(seen()).toEqual([START, ['studio.video.trim', 'rejected', 'Cancelled']]);
  });

  it('reports a failure and still hands it to the tool', async () => {
    const { result } = renderHook(() => useRenderJob('studio.video.trim'));
    await act(async () => {
      await expect(
        result.current.run(async () => {
          throw new RangeError('encoder');
        })
      ).rejects.toThrow('encoder');
    });
    expect(seen()).toEqual([START, ['studio.video.trim', 'failed', 'RangeError']]);
  });
});
