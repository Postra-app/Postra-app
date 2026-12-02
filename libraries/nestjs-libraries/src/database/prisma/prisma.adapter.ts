import { PrismaPg } from '@prisma/adapter-pg';
import { pgConnectionString } from '@gitroom/nestjs-libraries/chat/pg-connection';

// Since Prisma ORM 7 the client talks to the database through a driver
// adapter (node-postgres) instead of its own Rust engine, so the connection
// is configured the way pg understands it, not with the engine's URL
// parameters (sslaccept, sslcert, connection_limit, pool_timeout).
//
// TLS: the shared DATABASE_URL says sslmode=require. pgConnectionString asks
// pg for full verification by name, as Mastra's pool already does; the RDS CA
// is trusted through NODE_EXTRA_CA_CERTS (Dockerfile.dev).
//
// Pool: as many connections per process as before (DATABASE_CONNECTION_LIMIT,
// default 5), and a request waits up to 10 seconds for a free one or a new
// connection, as `pool_timeout=10` did. pg's own default is to wait forever.
export const prismaPoolConfig = (
  url: string | undefined = process.env.DATABASE_URL,
  env: NodeJS.ProcessEnv = process.env
) => {
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }
  const schema = new URL(url).searchParams.get('schema') ?? undefined;
  return {
    pool: {
      connectionString: pgConnectionString(url),
      max: Number(env.DATABASE_CONNECTION_LIMIT) || 5,
      connectionTimeoutMillis: 10_000,
    },
    schema,
  };
};

export const prismaAdapter = (url?: string) => {
  const { pool, schema } = prismaPoolConfig(url);
  return new PrismaPg(pool, schema ? { schema } : undefined);
};
