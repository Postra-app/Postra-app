#!/usr/bin/env node
/**
 * Boot-time database migration.
 *
 * Replaces `prisma db push`, which took production down twice (2026-07-08 and
 * again on the re-merge): db push refuses to apply anything it considers
 * data-loss (adding a unique index, tightening a column) without
 * --accept-data-loss, exits 1, and the container never starts. It also silently
 * reshapes the database to match the schema, so nobody reviews what runs
 * against production.
 *
 * `prisma migrate deploy` only applies reviewed migration files and never
 * invents DDL — but on a database that predates the migration history it would
 * try to replay the initial migration over existing tables and fail (P3009).
 * So this script baselines first, exactly once:
 *
 *   1. `_prisma_migrations` missing + application tables present  → mark the
 *      squashed init migration as already applied (the schema is already
 *      there), then deploy the rest.
 *   2. `_prisma_migrations` missing + empty database (fresh env)  → deploy
 *      everything from scratch.
 *   3. `_prisma_migrations` present (normal boot)                  → deploy
 *      whatever is pending; a no-op when there is nothing new.
 *
 * Idempotent: safe to run on every boot, every replica. Prisma lets one
 * `migrate deploy` in at a time (an advisory lock) and the others give up
 * after 10 seconds, so an instance that boots while another one migrates
 * waits its turn here instead of failing its boot.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// The CLI finds the schema, the migrations and the database URL in
// prisma.config.ts (Prisma ORM 7 dropped `--schema` from `db execute`).
const migrationsDir = join(
  root,
  'libraries/nestjs-libraries/src/database/prisma/migrations'
);

// The CLI's schema engine still reads TLS settings from the URL: verify the
// database's certificate when DATABASE_CA_FILE names its root CA
// (sslmode=require alone encrypts without checking it). The application
// connects through the pg adapter instead (prisma.adapter.ts).
{
  const url = process.env.DATABASE_URL;
  const ca = process.env.DATABASE_CA_FILE;
  if (url && ca && !url.includes('sslaccept=')) {
    if (!existsSync(ca)) {
      console.error(`DATABASE_CA_FILE ${ca} does not exist`);
      process.exit(1);
    }
    process.env.DATABASE_URL = `${url}${
      url.includes('?') ? '&' : '?'
    }sslaccept=strict&sslcert=${ca}`;
  }
}

const prisma = (args, opts = {}) =>
  // The CLI from the lockfile, the same version as @prisma/client: a pinned
  // `pnpm dlx prisma@x` drifted from it and was fetched on every boot.
  execFileSync('pnpm', ['exec', 'prisma', ...args], {
    cwd: root,
    stdio: opts.quiet ? 'pipe' : 'inherit',
    env: process.env,
  });

/**
 * True when the relation exists, false when Postgres says it does not.
 * Any other failure stops the boot: the probe used to read every error as
 * "missing table", so a CLI that refused its arguments (Prisma 7 dropped
 * `db execute --schema`) or an unreachable database looked like an empty one.
 */
const probe = (relation) => {
  const run = spawnSync('pnpm', ['exec', 'prisma', 'db', 'execute', '--stdin'], {
    cwd: root,
    input: `SELECT 1 FROM "${relation}" LIMIT 1;`,
    env: process.env,
    encoding: 'utf8',
  });
  if (run.status === 0) {
    return true;
  }
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  // Prisma ORM 7 reports it as P1014 ("The underlying table for model `X`
  // does not exist"); Postgres itself as `relation "X" does not exist`.
  const missing = new RegExp(
    `P1014[\\s\\S]*table for model \`${relation}\` does not exist|relation "${relation}" does not exist`
  );
  if (missing.test(output)) {
    return false;
  }
  process.stderr.write(output);
  console.error(`[db-migrate] could not check for "${relation}" — refusing to boot`);
  process.exit(1);
};

const migrations = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

/** Squashed init only — additive migrations must run via `migrate deploy`. */
const BASELINE_MIGRATION = '00000000000000_init';

if (!migrations.length) {
  console.error('[db-migrate] no migrations found — refusing to boot');
  process.exit(1);
}

const hasMigrationsTable = probe('_prisma_migrations');
// "User" is the oldest table in the schema and exists in every environment that
// ever ran the app, so it is a reliable "this database is not empty" probe.
const hasApplicationTables = hasMigrationsTable ? true : probe('User');

if (!hasMigrationsTable && hasApplicationTables) {
  const toBaseline = migrations.filter((name) => name === BASELINE_MIGRATION);
  if (!toBaseline.length) {
    console.error(
      `[db-migrate] ${BASELINE_MIGRATION} missing — cannot baseline existing database`
    );
    process.exit(1);
  }
  console.log(
    `[db-migrate] existing database without migration history — baselining ${
      toBaseline.length
    } squash migration(s); ${
      migrations.length - toBaseline.length
    } additive migration(s) will deploy next`
  );
  for (const name of toBaseline) {
    prisma(['migrate', 'resolve', '--applied', name]);
  }
} else if (!hasMigrationsTable) {
  console.log('[db-migrate] empty database — applying migrations from scratch');
} else {
  console.log('[db-migrate] applying pending migrations (if any)');
}

// Each attempt waits 10 seconds for the lock inside Prisma: 30 of them cover
// a migration of five minutes on the instance that got there first.
const LOCK_ATTEMPTS = 30;

for (let attempt = 1; ; attempt++) {
  const run = spawnSync(
    'pnpm',
    ['exec', 'prisma', 'migrate', 'deploy'],
    {
      cwd: root,
      stdio: ['inherit', 'pipe', 'pipe'],
      env: process.env,
      encoding: 'utf8',
    }
  );
  process.stdout.write(run.stdout ?? '');
  process.stderr.write(run.stderr ?? '');
  if (run.status === 0) {
    break;
  }
  const lockHeld = /advisory lock/i.test(`${run.stdout}${run.stderr}`);
  if (!lockHeld || attempt === LOCK_ATTEMPTS) {
    console.error(
      lockHeld
        ? `[db-migrate] the migration lock was still held after ${attempt} attempts — refusing to boot`
        : '[db-migrate] migrate deploy failed — refusing to boot'
    );
    process.exit(1);
  }
  console.log(
    `[db-migrate] another instance is migrating — waiting for it (attempt ${attempt} of ${LOCK_ATTEMPTS})`
  );
}
console.log('[db-migrate] database is up to date');
