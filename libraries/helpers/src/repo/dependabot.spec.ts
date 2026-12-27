import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';

// Dependabot gives a package to a group by dependency type before a group by
// wildcard pattern. On 2026-10-07 every @temporalio/* and @copilotkit/*
// package landed in "production" and the "ai" and "temporal" groups did
// nothing for them. The type groups have to exclude every pattern of the
// named groups, and this keeps those lists in step.

const root = join(__dirname, '..', '..', '..', '..');
const config = readFileSync(join(root, '.github', 'dependabot.yml'), 'utf8');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });

// Catalog entries under an npm: alias (pnpm-workspace.yaml): the name the repo
// depends on, and the package the registry, pnpm outdated and so the weekly
// freshness issue know it by. TypeScript 7 runs beside 6.0 this way.
const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
const catalog = workspace.split(/^catalog:\s*$/m)[1]?.split(/^\S/m)[0] || '';
const aliases = [
  ...catalog.matchAll(/^\s+'?([^'\s:]+)'?:\s*npm:(@?[^@\s]+)@/gm),
].map((m) => ({ name: m[1], real: m[2] }));

type Group = {
  name: string;
  dependencyType?: string;
  patterns: string[];
  exclude: string[];
};

// The npm entry only: groups sit at six spaces, their keys at eight, and
// every list is written on one line.
const npm = config.split(/^\s*- package-ecosystem:/m)[1];
const groups: Group[] = [];
for (const line of npm.split('\n')) {
  const group = line.match(/^ {6}([\w-]+):\s*$/);
  if (group) {
    groups.push({ name: group[1], patterns: [], exclude: [] });
    continue;
  }
  const current = groups[groups.length - 1];
  const key = line.match(/^ {8}([\w-]+):\s*(.+)$/);
  if (!current || !key) continue;
  const list = () => JSON.parse(key[2]) as string[];
  if (key[1] === 'patterns') current.patterns = list();
  if (key[1] === 'exclude-patterns') current.exclude = list();
  if (key[1] === 'dependency-type') current.dependencyType = JSON.parse(key[2]);
}

const byType = groups.filter((g) => g.dependencyType);
const byPattern = groups.filter((g) => !g.dependencyType);
const matches = (pattern: string, name: string) =>
  new RegExp(
    '^' +
      pattern.replace(/[.+?^${}()|[\]\\/]/g, '\\$&').replace(/\*/g, '.*') +
      '$'
  ).test(name);

describe('Dependabot groups', () => {
  it('reads the npm groups', () => {
    expect(byType.map((g) => g.name)).toEqual(['production', 'development']);
    expect(byPattern.length).toBeGreaterThan(0);
  });

  it.each(byType)(
    '$name excludes exactly the patterns of the named groups',
    ({ exclude }) => {
      // An extra entry is a package no group updates at all (axe-core stayed
      // excluded after it left the held group).
      const patterns = byPattern.flatMap((g) => g.patterns);
      expect([...exclude].sort()).toEqual([...patterns].sort());
    }
  );

  it('puts each dependency in at most one named group', () => {
    const doubled = deps.filter(
      (name) =>
        byPattern.filter((g) => g.patterns.some((p) => matches(p, name)))
          .length > 1
    );
    expect(doubled).toEqual([]);
  });

  // Packages we cannot take yet are ignored outright; a "held" group opened a
  // red PR every week instead (#371, #386). The freshness issue lists them.
  it('holds back only packages the repo depends on, with no PR of their own', () => {
    const held = [
      ...npm.matchAll(/^\s*- dependency-name: "([^"*]+)"\s*\n\s*update-types: \[([^\]]*)\]/gm),
    ]
      .filter((m) => m[2].includes('semver-minor'))
      .map((m) => m[1]);
    expect(held.length).toBeGreaterThan(0);
    const known = [...deps, ...aliases.map((a) => a.real)];
    expect(held.filter((name) => !known.includes(name))).toEqual([]);
    expect(groups.map((g) => g.name)).not.toContain('held');
  });

  // The backend passes our agents to CopilotKit's runtime, so both have to use
  // the same @ag-ui classes. Dependabot raised ours alone in #704 and the
  // backend stopped compiling.
  it.each(['@ag-ui/client', '@ag-ui/core'])(
    'keeps %s on the version CopilotKit asks for',
    (name) => {
      const runtime = JSON.parse(
        readFileSync(join(root, 'node_modules/@copilotkit/runtime/package.json'), 'utf8')
      );
      expect(pkg.dependencies[name]).toBe(runtime.dependencies[name]);
    }
  );

  // Dependabot cannot bump a dependency written as an npm: alias (the name in
  // package.json is not the package), and pnpm outdated reports it under its
  // real name. Held back under both, the freshness issue lists it whenever a
  // newer release is out.
  it('holds back every npm: alias under its own name and its real one', () => {
    expect(aliases.map((a) => a.name).sort()).toEqual(['@typescript/native', 'typescript']);
    const held = [
      ...npm.matchAll(/^\s*- dependency-name: "([^"*]+)"\s*\n\s*update-types: \[([^\]]*semver-patch[^\]]*)\]/gm),
    ].map((m) => m[1]);
    for (const { name, real } of aliases) {
      expect(deps).toContain(name);
      expect(held).toEqual(expect.arrayContaining([name, real]));
    }
  });

  // An ignore without update-types also stops security updates; naming the
  // version-update types keeps them coming.
  it('never ignores security updates', () => {
    const entries = config.split(/^\s*- dependency-name:/m).slice(1);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.split('\n')[1] || '').toMatch(/^\s*update-types: \["version-update:/);
    }
  });

  // One job handles every group of an entry and is stopped after 55 minutes.
  // A month of npm releases (70+ packages) did not fit: the job was cancelled
  // before "production" and "development" opened a pull request. A week
  // fits. The smaller entries stay monthly.
  it('runs the root npm updates weekly and the others monthly', () => {
    expect(npm).toMatch(/schedule:\n\s+interval: "weekly"/);
    const intervals = [...config.matchAll(/^\s*interval:\s*"(\w+)"/gm)].map((m) => m[1]);
    expect(intervals.filter((i) => i === 'weekly')).toHaveLength(1);
    expect(intervals.filter((i) => i !== 'weekly' && i !== 'monthly')).toEqual([]);
  });

  // Majors one by one ran Dependabot past its 55-minute limit. They are ignored
  // for version updates only; the maintainers track them outside this
  // repository, which keeps no open list of what it is behind on.
  it('leaves majors out of version updates, and keeps no list of them here', () => {
    expect(npm).toMatch(
      /ignore:\n\s+- dependency-name: "\*"\n\s+update-types: \["version-update:semver-major"\]/
    );
    expect(existsSync(join(root, '.github', 'workflows', 'dependency-freshness.yml'))).toBe(false);
  });

  // pgAdmin and RedisInsight ran on :latest in the dev compose, Spotlight in
  // the self-host one, and the e2e stack's Temporal had no watcher at all.
  // Exact tags everywhere, and Dependabot watches every compose directory.
  it.each([
    'docker-compose.dev.yaml',
    'docker-compose.yaml',
    'e2e/stack/docker-compose.yml',
  ])('pins every image in %s and watches its directory', (file) => {
    const compose = readFileSync(join(root, file), 'utf8');
    const images = [...compose.matchAll(/^\s*image:\s*(\S+)/gm)].map(
      (m) => m[1]
    );
    expect(images.length).toBeGreaterThan(0);
    expect(images.filter((image) => /:latest$|^[^:]+$/.test(image))).toEqual(
      []
    );
    const dir = `/${dirname(file)}`.replace(/\/\.$/, '/');
    const block = config.split(/^\s*- package-ecosystem:/m).find((b) =>
      b.startsWith(' "docker-compose"')
    );
    expect(block).toContain(`"${dir}"`);
  });

  // server and admin-tools share a version: admin-tools migrates the schema
  // the server is about to run on. The self-host file ran auto-setup, which
  // ended at 1.29, so Dependabot could not take it to the production version.
  it.each(['docker-compose.dev.yaml', 'docker-compose.yaml'])(
    'keeps Temporal server and admin-tools on one version in %s',
    (file) => {
      const compose = readFileSync(join(root, file), 'utf8');
      const tags = [
        ...compose.matchAll(/image:\s*temporalio\/(server|admin-tools):(\S+)/g),
      ].map((m) => m[2]);
      expect(tags.length).toBeGreaterThanOrEqual(3);
      expect(new Set(tags).size).toBe(1);
    }
  );
});
