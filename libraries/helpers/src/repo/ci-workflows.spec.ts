import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

// CI runs on one explicit Ubuntu image, the newest GitHub offers. Not
// "ubuntu-latest": that label moves on GitHub's schedule (24.04 → 26.04 from
// 2026-10-19), and Playwright 1.58 had no browsers for 26.04, so the deploy
// smoke would have broken on whatever day the runner flipped. Moving is a
// PR that CI checks; runner-freshness.yml opens an issue when a newer image
// exists.
//
// Playwright installs in CI take their version from the root devDependency.
// Copies written into workflows did not follow upgrades.

const root = join(__dirname, '..', '..', '..', '..');
const dir = join(root, '.github', 'workflows');
const workflows = readdirSync(dir)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));

const labels = workflows.flatMap(({ name, text }) =>
  [...text.matchAll(/^\s*runs-on:\s*'?([^'\s]+)'?\s*$/gm)].map((m) => ({
    name,
    label: m[1],
  }))
);

describe('CI workflows', () => {
  it('run on one explicit Ubuntu image', () => {
    expect(labels.length).toBeGreaterThan(0);
    for (const { name, label } of labels) {
      expect(`${name}: ${label}`).toMatch(/: ubuntu-\d\d\.04$/);
    }
    expect(new Set(labels.map((l) => l.label)).size).toBe(1);
  });

  it.each(workflows)(
    '$name installs Playwright at the root devDependency version',
    ({ text }) => {
      expect(text).not.toMatch(/@playwright\/test@\d/);
    }
  );

  // Same for the Prisma CLI: `pnpm dlx prisma@6.5.0` in the scripts, the boot
  // migration and CI kept running 6.5 after @prisma/client moved to 6.19.
  it.each([
    ...workflows,
    {
      name: 'package.json scripts',
      text: JSON.stringify(
        JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
      ),
    },
    {
      name: 'scripts/db-migrate.mjs',
      text: readFileSync(join(root, 'scripts', 'db-migrate.mjs'), 'utf8'),
    },
  ])('$name runs the Prisma CLI from one version source', ({ text }) => {
    expect(text).not.toMatch(/prisma@\d/);
  });

  // Node and pnpm come from package.json (volta.node, packageManager).
  // Copies in workflows went stale: CI built on 22.12.0 while production ran
  // 22.20, and isomorphic-dompurify 3.23 needs 22.22.2.
  it.each(workflows)(
    '$name takes Node and pnpm from package.json',
    ({ text }) => {
      expect(text).not.toMatch(/node-version:\s*['"]?\d/);
      expect(text).not.toMatch(/node-version:\s*\$\{\{\s*matrix/);
      expect(text).not.toMatch(
        /action-setup@[^\n]*\n\s+with:\n(\s+[a-z_-]+:[^\n]*\n)*?\s+version:/
      );
    }
  );

  // Nothing scheduled publishes real posts. The nightly canary posted ads on
  // Telegram, Discord, Mastodon and Bluesky every day, and Mastodon suspended
  // the account for spam on 2026-10-12. Publishing runs are manual only.
  it.each(workflows)('$name publishes nothing on a schedule', ({ text }) => {
    if (!/^\s*schedule:/m.test(text)) return;
    expect(text).not.toMatch(/--project[= ]publish-/);
  });

  // The app lives on app.postra.co.uk since 2026-10-15. The deploy health
  // check and rollback still asked app-dev.postra.pl, which only answered
  // because the old name points at the same load balancer.
  it.each(workflows)('$name checks the app on app.postra.co.uk', ({ text }) => {
    expect(text).not.toMatch(/app(-dev)?\.postra\.pl/);
  });

  // The image installed pnpm@10.6.1 written into the Dockerfile and pm2 with
  // no version at all. Both come from var/docker/tools/package.json now,
  // which Dependabot watches, and pnpm there is the repo's packageManager.
  it('installs the image tools from one pinned manifest', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const tools = JSON.parse(
      readFileSync(join(root, 'var', 'docker', 'tools', 'package.json'), 'utf8')
    ).dependencies;
    const docker = readFileSync(join(root, 'Dockerfile.dev'), 'utf8');
    expect(`pnpm@${tools.pnpm}`).toBe(pkg.packageManager);
    for (const version of Object.values(tools)) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(docker).toContain('var/docker/tools/package.json');
    expect(docker).not.toMatch(/install[^\n]*\b(pnpm|pm2)(@|\s|$)/);
    expect(docker).toMatch(/pnpm install --frozen-lockfile/);
  });

  // pm2 kept every process's output in /www/.pm2/logs for ever and nginx wrote
  // access.log into the container, read by nobody and reset only by a deploy.
  // pm2-logrotate comes from the same pinned manifest as pm2 (Dependabot
  // watches it), is installed as the user pm2 runs as, and nginx logs to the
  // container's output, which Docker rotates.
  it('rotates the logs inside the image', () => {
    const tools = JSON.parse(
      readFileSync(join(root, 'var', 'docker', 'tools', 'package.json'), 'utf8')
    ).dependencies;
    const docker = readFileSync(join(root, 'Dockerfile.dev'), 'utf8');
    const nginx = readFileSync(
      join(root, 'var', 'docker', 'nginx.conf'),
      'utf8'
    );
    expect(tools['pm2-logrotate']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(docker).toMatch(
      /pm2 install "pm2-logrotate@\$\(node -p "require\('\/tmp\/tools\/package\.json'\)\.dependencies\['pm2-logrotate'\]"\)"/
    );
    expect(docker).toMatch(/pm2 set pm2-logrotate:max_size \d+M/);
    expect(docker).toMatch(/pm2 set pm2-logrotate:retain \d+/);
    expect(docker.indexOf('USER www')).toBeGreaterThan(0);
    expect(docker.indexOf('USER www')).toBeLessThan(
      docker.indexOf('pm2 install')
    );
    // The global install must leave the module to pm2.
    expect(docker).toMatch(/filter\(\(\[n\]\) => n !== 'pm2-logrotate'\)/);
    expect(nginx).toMatch(/^\s*access_log\s+\/dev\/stdout(\s+\w+)?;/m);
    expect(nginx).toMatch(/^\s*error_log\s+\/dev\/stderr/m);
    expect(nginx).not.toMatch(/\/var\/log\/nginx\/access\.log/);
  });

  // pnpm 10.34 runs no build scripts in `pnpm dlx` unless allowed: Prisma then
  // downloaded its engines in the middle of `migrate diff`, and one dropped
  // connection failed the job.
  it('lets dlx prisma install its engines', () => {
    const dlx = workflows
      .flatMap(({ text }) => text.split('\n'))
      .filter((line) => /pnpm dlx\b.*\bprisma@/.test(line));
    expect(dlx.length).toBeGreaterThan(0);
    for (const line of dlx) {
      expect(line).toContain('--allow-build=@prisma/engines');
    }
  });

  // The stack makes video poster frames with ffmpeg, as the app image does.
  // The nightly Firefox/WebKit run had no ffmpeg on its runner: the media
  // library tests waited a minute for a poster that never came, every night.
  // One unbounded `playwright install --with-deps` once pulled apt packages
  // at 90 kB/s for 25 of the job's 30 minutes, and the stack shard was
  // cancelled before a test ran. Browsers, their packages and ffmpeg go
  // through one script, whose every apt call has a time limit.
  const installScript = join(root, 'scripts', 'ci-install-browsers.sh');

  it.each(workflows.filter((w) => w.text.includes('e2e:stack')))(
    '$name installs the browsers and ffmpeg through the bounded script before the stack starts',
    ({ text }) => {
      const install = text.search(/bash scripts\/ci-install-browsers\.sh /);
      expect(install).toBeGreaterThan(-1);
      expect(install).toBeLessThan(text.search(/pnpm e2e:stack/));
    }
  );

  it('installs Playwright browsers and apt packages only through that script', () => {
    for (const { text } of workflows) {
      expect(text).not.toMatch(/playwright install|apt-get/);
    }
    const script = readFileSync(installScript, 'utf8');
    expect(script).toMatch(/apt-get install[^\n]*\bffmpeg\b/);
    const aptCalls = script
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .filter((line) => /playwright install|apt-get install/.test(line));
    expect(aptCalls.length).toBeGreaterThanOrEqual(3);
    for (const line of aptCalls) {
      expect(line).toMatch(/\btimeout\b/);
    }
  });

  // The stack's backend died with EADDRINUSE on 53000 in CI. Every stack port
  // is inside Linux's ephemeral range, so the runner reserves them before the
  // stack starts; a new port in the stack config must be added to that list.
  it.each(workflows.filter((w) => w.text.includes('e2e:stack')))(
    '$name reserves every stack port on the runner before the stack starts',
    ({ text }) => {
      const reserved = text
        .match(/ip_local_reserved_ports=([0-9,]+)/)![1]
        .split(',')
        .map(Number);
      const stack = ['playwright.config.ts', 'docker-compose.yml', 'stack.env']
        .map((f) => readFileSync(join(root, 'e2e', 'stack', f), 'utf8'))
        .join('\n');
      const used = new Set(
        [
          ...stack.matchAll(
            /(?:localhost:|-p |PORT=|^\s*- ")(\d{4,5})(?::|\b)/gm
          ),
        ].map((m) => Number(m[1]))
      );
      expect(used.size).toBeGreaterThanOrEqual(8);
      for (const port of used) {
        expect(reserved).toContain(port);
      }
    }
  );

  // Every stage, not only the first: the image that ships is the last one,
  // and Dependabot moves each FROM line on its own.
  it('builds every stage of the production image on the Node in volta.node', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const docker = readFileSync(join(root, 'Dockerfile.dev'), 'utf8');
    const images = [...docker.matchAll(/^FROM node:(\S+)/gm)].map((m) => m[1]);
    expect(images.length).toBeGreaterThanOrEqual(2);
    // A prefix, not a pattern: the version is compared as plain text.
    for (const image of images) {
      expect(`${image.split('-')[0]}-`).toBe(`${pkg.volta.node}-`);
    }
  });

  // Caches of closed pull requests and deleted branches cannot be read by
  // anything, yet they pushed main's own caches out of the repository's
  // cache limit.
  it('deletes the caches of a closed pull request or deleted branch, without running its code', () => {
    const text = readFileSync(join(dir, 'cache-cleanup.yml'), 'utf8');
    expect(text).toMatch(/pull_request:\s*\n\s*types: \[closed\]/);
    expect(text).toMatch(/^\s*delete:\s*$/m);
    expect(text).toMatch(/refs\/pull\/\{0\}\/merge/);
    expect(text).toMatch(/permissions:\s*\n\s*actions: write\s*\n\s*\n/);
    expect(text).not.toMatch(/actions\/checkout|pull_request_target/);
  });
});
