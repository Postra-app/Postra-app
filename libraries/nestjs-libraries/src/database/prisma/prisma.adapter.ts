import { existsSync } from 'fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgConnectionString } from '@gitroom/nestjs-libraries/chat/pg-connection';

// Since Prisma ORM 7 the client talks to the database through a driver
// adapter (node-postgres) instead of its own Rust engine, so the connection
// is configured the way pg understands it.
//
// TLS: the shared DATABASE_URL says sslmode=require. pgConnectionString asks
// pg for full verification by name, as Mastra's pool already does; the RDS CA
// is trusted through NODE_EXTRA_CA_CERTS (Dockerfile.dev). DATABASE_CA_FILE,
// when set, names the CA to trust instead (pg's sslrootcert); set and missing
// is a misconfiguration and stops the start rather than connecting unverified.
//
// Pool: as many connections per process as before (DATABASE_CONNECTION_LIMIT,
// default 5), and a request waits up to 10 seconds for a free one or a new
// connection, as `pool_timeout=10` did. pg's own default is to wait forever.
//
// A URL written for Prisma 6 keeps working: its engine parameters are read
// and left out of the pg URL. connection_limit and pool_timeout set the pool;
// sslcert named the server's CA there (pg's sslrootcert; pg's own sslcert is
// a client certificate); sslaccept=accept_invalid_certs is pg's no-verify.
// Parameters in the URL win over pg options given beside it, so everything
// goes through the URL.
export const prismaPoolConfig = (
  url: string | undefined = process.env.DATABASE_URL,
  env: NodeJS.ProcessEnv = process.env
) => {
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }
  const parsed = new URL(url);
  const params = parsed.searchParams;
  const take = (name: string) => {
    const value = params.get(name);
    params.delete(name);
    return value ?? undefined;
  };

  const schema = take('schema');
  const connectionLimit = Number(take('connection_limit')) || undefined;
  const poolTimeout = Number(take('pool_timeout')) || undefined;
  const serverCa = take('sslcert');
  const sslAccept = take('sslaccept');

  const caFile = env.DATABASE_CA_FILE;
  if (caFile && !existsSync(caFile)) {
    throw new Error(`DATABASE_CA_FILE ${caFile} does not exist`);
  }
  const rootCert = params.get('sslrootcert') ?? caFile ?? serverCa;
  if (rootCert) {
    params.set('sslrootcert', rootCert);
  }
  if (sslAccept === 'accept_invalid_certs') {
    params.set('sslmode', 'no-verify');
  }

  return {
    pool: {
      connectionString: pgConnectionString(parsed.toString()),
      max: connectionLimit ?? (Number(env.DATABASE_CONNECTION_LIMIT) || 5),
      connectionTimeoutMillis: (poolTimeout ?? 10) * 1000,
    },
    schema,
  };
};

export const prismaAdapter = (url?: string) => {
  const { pool, schema } = prismaPoolConfig(url);
  return new PrismaPg(pool, schema ? { schema } : undefined);
};
