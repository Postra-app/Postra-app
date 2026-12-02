import { readFileSync } from 'fs';
import { join } from 'path';

// A release that was published hours ago can be a hijacked one; such releases
// are usually pulled from the registry within days. pnpm refuses to resolve a
// version younger than minimumReleaseAge (minutes), for transitive
// dependencies too. Without the setting a relock takes whatever is newest.

const root = join(__dirname, '..', '..', '..', '..');
const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');

describe('release age', () => {
  it('waits at least three days before a new release can be resolved', () => {
    const minutes = workspace.match(/^minimumReleaseAge:\s*(\d+)\s*$/m);
    expect(minutes).not.toBeNull();
    expect(Number(minutes![1])).toBeGreaterThanOrEqual(3 * 24 * 60);
  });

  it('lets no package skip the wait', () => {
    expect(workspace).not.toMatch(/^minimumReleaseAgeExclude:/m);
  });
});
