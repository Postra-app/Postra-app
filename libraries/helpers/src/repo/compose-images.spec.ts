import { readFileSync } from 'fs';
import { join } from 'path';

// The self-host compose file is where the version of each shared image is set.
// The dev and e2e stacks run the same images, so an image that appears there
// and in the self-host file must carry the same tag: when one file is bumped
// alone, the stack tests a version that is not the one deployed (the stacks
// ran Redis 7 while self-host and production ran 8.10.3).
const root = join(__dirname, '..', '..', '..', '..');
const source = 'docker-compose.yaml';
const followers = [
  'docker-compose.dev.yaml',
  'e2e/stack/docker-compose.yml',
  // The CI service containers run the stack tests too.
  '.github/workflows/ci.yml',
];

const images = (file: string) =>
  [...readFileSync(join(root, file), 'utf8').matchAll(/^\s*image:\s*(\S+)\s*$/gm)].map(
    (m) => m[1]
  );

const repository = (ref: string) => ref.replace(/[:@].*$/, '');

describe('compose images', () => {
  const pinned = new Map<string, Set<string>>();
  for (const ref of images(source)) {
    const name = repository(ref);
    pinned.set(name, (pinned.get(name) ?? new Set()).add(ref));
  }

  it('the self-host file pins the shared images', () => {
    expect(pinned.get('redis')).toBeDefined();
    expect(pinned.get('postgres')).toBeDefined();
  });

  it.each(followers)('%s uses the self-host tag of every image both run', (file) => {
    const drift = images(file).filter((ref) => {
      const allowed = pinned.get(repository(ref));
      return allowed !== undefined && !allowed.has(ref);
    });
    expect(drift).toEqual([]);
  });

  // "postgres:17" moved to each new 17.x on its own, untested: every
  // database image names its exact version, and Dependabot proposes the next.
  it.each([source, ...followers])('%s names an exact version of every database image', (file) => {
    const floating = images(file).filter(
      (ref) => ['postgres', 'redis'].includes(repository(ref)) && !/:\d+\.\d+(\.\d+)?(-[a-z0-9.]+)?$/.test(ref)
    );
    expect(floating).toEqual([]);
  });
});
