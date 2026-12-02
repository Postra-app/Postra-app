import { prismaPoolConfig } from './prisma.adapter';

describe('prismaPoolConfig', () => {
  const production =
    'postgresql://u:p@db.eu-west-2.rds.amazonaws.com:5432/postra?schema=public&sslmode=require';

  it('verifies the database certificate by name, as the Mastra pool does', () => {
    const { pool } = prismaPoolConfig(production, {});
    expect(pool.connectionString).toContain('sslmode=verify-full');
    expect(pool.connectionString).not.toContain('sslmode=require');
  });

  it('keeps the schema of the URL for the generated queries', () => {
    expect(prismaPoolConfig(production, {}).schema).toBe('public');
    expect(prismaPoolConfig('postgresql://u:p@localhost:55432/stack', {}).schema).toBeUndefined();
  });

  it('keeps five connections per process unless DATABASE_CONNECTION_LIMIT says otherwise', () => {
    expect(prismaPoolConfig(production, {}).pool.max).toBe(5);
    expect(prismaPoolConfig(production, { DATABASE_CONNECTION_LIMIT: '9' }).pool.max).toBe(9);
  });

  it('waits at most 10 seconds for a connection instead of forever', () => {
    expect(prismaPoolConfig(production, {}).pool.connectionTimeoutMillis).toBe(10_000);
  });

  it('refuses to start without a database URL', () => {
    expect(() => prismaPoolConfig('', {})).toThrow('DATABASE_URL is not set');
  });
});
