// Prisma CLI configuration (Prisma ORM 7): where the schema and the
// migrations live, and the database the CLI talks to (migrate deploy,
// migrate resolve, migrate diff, db execute, db seed). The application itself
// connects through the pg driver adapter in prisma.adapter.ts, not through
// this URL.
//
// No runtime imports: CI's schema check runs the CLI with `pnpm dlx` and no
// node_modules, so this file must load on its own (the type import is erased).
import type { PrismaConfig } from 'prisma/config';

// Prisma 7 no longer reads .env by itself. Node's loader does, without
// overriding what the environment already sets; in the container and in CI
// there is no .env and the variables come from the environment.
try {
  process.loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

export default {
  schema: 'libraries/nestjs-libraries/src/database/prisma/schema.prisma',
  migrations: {
    path: 'libraries/nestjs-libraries/src/database/prisma/migrations',
    seed: 'pnpm dlx tsx prisma/seed.ts',
  },
  datasource: {
    // process.env, not env(): `prisma generate` runs at install and in the
    // image build, where no database is configured, and env() would throw.
    url: process.env.DATABASE_URL,
    // Only `migrate diff --from-migrations` needs it (CI's schema check).
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
} satisfies PrismaConfig;
