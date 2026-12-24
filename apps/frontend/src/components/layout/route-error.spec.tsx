/**
 * @jest-environment jsdom
 */
const reloadPage = jest.fn();
jest.mock('@gitroom/frontend/components/layout/stale-build', () => ({
  ...jest.requireActual('@gitroom/frontend/components/layout/stale-build'),
  reloadPage: () => reloadPage(),
}));
const captureException = jest.fn();
jest.mock('@sentry/nextjs', () => ({
  captureException: (error: unknown) => captureException(error),
}));
const reportFeature = jest.fn();
jest.mock('@gitroom/react/helpers/report.feature', () => ({
  ...jest.requireActual('@gitroom/react/helpers/report.feature'),
  reportFeature: (...args: unknown[]) => reportFeature(...args),
}));

import { render, screen, cleanup } from '@testing-library/react';
import { RouteError } from './route-error';
import {
  canReloadForStaleBuild,
  isStaleBuildError,
  STALE_BUILD_RELOAD_GAP_MS,
} from './stale-build';

// What the browser throws when a script of an earlier build is gone.
const missingScript = () =>
  Object.assign(
    new Error('Failed to load chunk /_next/static/chunks/0a1b2c.js'),
    { name: 'ChunkLoadError' }
  );

describe('RouteError', () => {
  let consoleError: jest.SpyInstance;
  beforeEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/launches');
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    jest.clearAllMocks();
    consoleError.mockRestore();
  });

  it('loads the page again, without the error screen, when a script of an earlier build is gone', () => {
    render(
      <RouteError error={missingScript()} reset={jest.fn()} segment="(app)" />
    );

    expect(reloadPage).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Something went wrong')).toBeNull();
    expect(captureException).not.toHaveBeenCalled();
    expect(reportFeature).toHaveBeenCalledWith('page.crash', 'rejected', {
      code: 'StaleBuild:launches',
    });
  });

  it('shows the screen when the script is still missing after that reload', () => {
    render(
      <RouteError error={missingScript()} reset={jest.fn()} segment="(app)" />
    );
    cleanup();
    jest.clearAllMocks();

    render(
      <RouteError error={missingScript()} reset={jest.fn()} segment="(app)" />
    );

    expect(reloadPage).not.toHaveBeenCalled();
    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(reportFeature).toHaveBeenCalledWith('page.crash', 'failed', {
      code: 'ChunkLoadError:launches',
    });
  });

  it('shows the screen when the reload cannot be remembered', () => {
    const setItem = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });

    render(
      <RouteError error={missingScript()} reset={jest.fn()} segment="(app)" />
    );
    setItem.mockRestore();

    expect(reloadPage).not.toHaveBeenCalled();
    expect(screen.getByText('Something went wrong')).toBeTruthy();
  });

  it('keeps the screen for any other crash', () => {
    render(
      <RouteError
        error={
          new TypeError("Cannot read properties of undefined (reading 'map')")
        }
        reset={jest.fn()}
        segment="(app)"
      />
    );

    expect(reloadPage).not.toHaveBeenCalled();
    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(reportFeature).toHaveBeenCalledWith('page.crash', 'failed', {
      code: 'TypeError:launches',
    });
  });
});

describe('stale build', () => {
  const store = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
  };

  it('knows a missing script or stylesheet by name and by message', () => {
    expect(isStaleBuildError(missingScript())).toBe(true);
    expect(isStaleBuildError(new Error('Loading chunk 4821 failed.'))).toBe(
      true
    );
    expect(isStaleBuildError(new Error('Loading CSS chunk 12 failed.'))).toBe(
      true
    );
    expect(isStaleBuildError(new TypeError('Load failed'))).toBe(false);
    expect(isStaleBuildError(undefined)).toBe(false);
  });

  it('allows a reload again once the gap has passed', () => {
    const session = store();
    session.setItem('postra:stale-build-reload', '1000');

    expect(canReloadForStaleBuild(missingScript(), session, 2000)).toBe(false);
    expect(
      canReloadForStaleBuild(
        missingScript(),
        session,
        1000 + STALE_BUILD_RELOAD_GAP_MS
      )
    ).toBe(true);
  });

  it('does not reload when the browser blocks session storage', () => {
    const blocked = jest
      .spyOn(window, 'sessionStorage', 'get')
      .mockImplementation(() => {
        throw new Error('SecurityError');
      });

    expect(canReloadForStaleBuild(missingScript())).toBe(false);
    blocked.mockRestore();
  });
});
