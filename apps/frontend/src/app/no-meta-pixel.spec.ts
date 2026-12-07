import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

// Meta's pixel needs a consent banner we do not have, so it is not part of
// Postra. Its script (public/f.js, 500 KB) was still served after the code
// that loaded it was switched off; neither may come back.
const root = join(__dirname, '..', '..', '..', '..');

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    return /\.(tsx?|jsx?)$/.test(name) && !/\.spec\./.test(name) ? [path] : [];
  });

describe('Meta pixel', () => {
  it('the frontend does not serve the pixel script', () => {
    expect(existsSync(join(root, 'apps/frontend/public/f.js'))).toBe(false);
  });

  it('no frontend source calls fbq', () => {
    const offenders = [
      'apps/frontend/src',
      'libraries/react-shared-libraries/src',
      'libraries/helpers/src',
    ]
      .flatMap((dir) => files(join(root, dir)))
      .filter((f) => /\bfbq\s*\(/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
