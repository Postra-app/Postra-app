import { trimTrailingSlashes } from './trim.trailing.slashes';

describe('trimTrailingSlashes', () => {
  it('drops every slash at the end and nothing else', () => {
    expect(trimTrailingSlashes('https://lemmy.example/')).toBe('https://lemmy.example');
    expect(trimTrailingSlashes('https://lemmy.example///')).toBe('https://lemmy.example');
    expect(trimTrailingSlashes('https://lemmy.example/a//b')).toBe('https://lemmy.example/a//b');
    expect(trimTrailingSlashes('/')).toBe('');
    expect(trimTrailingSlashes('')).toBe('');
  });

  // `/\/+$/` took ~0.5 s on 40 000 slashes and grows with the square of
  // the run: a URL in a request body could hold the event loop.
  it('takes linear time on a long run of slashes that does not end the value', () => {
    const value = 'https://a.example/' + '/'.repeat(200_000) + 'x';
    const started = performance.now();
    expect(trimTrailingSlashes(value)).toBe(value);
    expect(trimTrailingSlashes(value + '//')).toBe(value);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
