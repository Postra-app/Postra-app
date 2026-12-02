import fs from 'fs';
import os from 'os';
import path from 'path';
import { prismaPoolConfig } from './prisma.adapter';

describe('prismaPoolConfig', () => {
  const production =
    'postgresql://u:p@db.eu-west-2.rds.amazonaws.com:5432/postra?schema=public&sslmode=require';
  const ca = path.join(os.tmpdir(), 'prisma-adapter-ca.pem');
  beforeAll(() => fs.writeFileSync(ca, 'cert'));
  afterAll(() => fs.rmSync(ca, { force: true }));

  const params = (connectionString: string) => new URL(connectionString).searchParams;

  it('verifies the database certificate by name, as the Mastra pool does', () => {
    const { pool } = prismaPoolConfig(production, {});
    expect(params(pool.connectionString).get('sslmode')).toBe('verify-full');
  });

  it('keeps the schema of the URL for the generated queries, out of the pg URL', () => {
    const { pool, schema } = prismaPoolConfig(production, {});
    expect(schema).toBe('public');
    expect(params(pool.connectionString).has('schema')).toBe(false);
    expect(prismaPoolConfig('postgresql://u:p@localhost:55432/stack', {}).schema).toBeUndefined();
  });

  it('keeps five connections per process unless DATABASE_CONNECTION_LIMIT says otherwise', () => {
    expect(prismaPoolConfig(production, {}).pool.max).toBe(5);
    expect(prismaPoolConfig(production, { DATABASE_CONNECTION_LIMIT: '9' }).pool.max).toBe(9);
  });

  it('waits at most 10 seconds for a connection instead of forever', () => {
    expect(prismaPoolConfig(production, {}).pool.connectionTimeoutMillis).toBe(10_000);
  });

  it('honours the pool settings a Prisma 6 URL carries', () => {
    const { pool } = prismaPoolConfig(`${production}&connection_limit=1&pool_timeout=3`, {
      DATABASE_CONNECTION_LIMIT: '9',
    });
    expect(pool.max).toBe(1);
    expect(pool.connectionTimeoutMillis).toBe(3_000);
    expect(params(pool.connectionString).has('connection_limit')).toBe(false);
    expect(params(pool.connectionString).has('pool_timeout')).toBe(false);
  });

  it('trusts the CA that DATABASE_CA_FILE names', () => {
    const { pool } = prismaPoolConfig(production, { DATABASE_CA_FILE: ca });
    expect(params(pool.connectionString).get('sslrootcert')).toBe(ca);
    expect(params(pool.connectionString).get('sslmode')).toBe('verify-full');
  });

  it('stops the start when DATABASE_CA_FILE names a file that is not there', () => {
    expect(() => prismaPoolConfig(production, { DATABASE_CA_FILE: '/nowhere/ca.pem' })).toThrow(
      'DATABASE_CA_FILE /nowhere/ca.pem does not exist'
    );
  });

  it("reads a Prisma 6 sslcert (the server's CA) as pg's sslrootcert, not as a client certificate", () => {
    const { pool } = prismaPoolConfig(`${production}&sslaccept=strict&sslcert=${ca}`, {});
    expect(params(pool.connectionString).get('sslrootcert')).toBe(ca);
    expect(params(pool.connectionString).has('sslcert')).toBe(false);
    expect(params(pool.connectionString).has('sslaccept')).toBe(false);
  });

  it('refuses to start without a database URL', () => {
    expect(() => prismaPoolConfig('', {})).toThrow('DATABASE_URL is not set');
  });
});
