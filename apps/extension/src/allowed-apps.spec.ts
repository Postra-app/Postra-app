import { readFileSync } from 'fs';
import { join } from 'path';
import { findApp, isBackendAllowed, senderOrigin } from './allowed-apps';

describe('which pages the extension answers', () => {
  it('answers the app and a local install, nothing else', () => {
    expect(findApp('https://app.postra.co.uk')).toBeDefined();
    expect(findApp('http://localhost:4200')).toBeDefined();
    for (const origin of [
      undefined,
      'https://postra.co.uk',
      'https://status.postra.co.uk',
      'https://cdn.postra.co.uk',
      'http://app.postra.co.uk',
      'https://app.postra.co.uk.evil.example',
      'https://evil.example',
    ]) {
      expect(findApp(origin)).toBeUndefined();
    }
  });

  it('reads the origin of a sender, not its whole address', () => {
    expect(senderOrigin({ origin: 'https://app.postra.co.uk' })).toBe('https://app.postra.co.uk');
    expect(senderOrigin({ url: 'https://app.postra.co.uk/launches?x=1' })).toBe('https://app.postra.co.uk');
    expect(findApp(senderOrigin({ url: 'https://evil.example/?https://app.postra.co.uk' }))).toBeUndefined();
    expect(senderOrigin({ url: 'not a url' })).toBeUndefined();
    expect(senderOrigin({})).toBeUndefined();
  });

  it('lets each app store only its own API as the place cookies go', () => {
    const app = findApp('https://app.postra.co.uk')!;
    const local = findApp('http://localhost:4200')!;
    expect(isBackendAllowed('https://app.postra.co.uk/api', [app])).toBe(true);
    expect(isBackendAllowed('http://localhost:3000', [local])).toBe(true);
    for (const url of [
      'https://evil.example',
      'https://app.postra.co.uk.evil.example/api',
      'https://app.postra.co.uk/api/../other',
      'http://localhost:3000',
      undefined,
      42,
    ]) {
      expect(isBackendAllowed(url, [app])).toBe(false);
    }
    // an entry stored by an older version can point anywhere
    expect(isBackendAllowed('https://evil.example')).toBe(false);
    expect(isBackendAllowed('https://app.postra.co.uk/api')).toBe(true);
  });
});

describe('the extension uses the list', () => {
  const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');
  const background = read('src/background.ts');

  it('checks the sender, the stored backend and each refresh', () => {
    expect(background).toMatch(/const app = findApp\(senderOrigin\(sender\)\)/);
    expect(background).toMatch(/isBackendAllowed\(message\.backendUrl, \[app\]\)/);
    expect(background).toMatch(/if \(!isBackendAllowed\(entry\.backendUrl\)\) continue;/);
  });

  it('has one version: both manifests and the package agree, and the code reads the manifest', () => {
    const versions = ['manifest.json', 'manifest.dev.json', 'package.json'].map((file) => JSON.parse(read(file)).version);
    expect(new Set(versions).size).toBe(1);
    expect(background).toContain('chrome.runtime.getManifest().version');
    expect(background).not.toMatch(/EXTENSION_VERSION = '/);
  });

  it.each(['manifest.json', 'manifest.dev.json'])('%s lets only the app and localhost connect', (file) => {
    expect(JSON.parse(read(file)).externally_connectable.matches).toEqual([
      'http://localhost/*',
      'https://localhost/*',
      'https://app.postra.co.uk/*',
    ]);
  });
});
