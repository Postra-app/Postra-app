// Prisma CLI configuration (Prisma ORM 7): where the schema and the
// migrations live, and the database the CLI talks to (migrate deploy,
// migrate resolve, db execute, db seed). The application itself connects
// through the pg driver adapter in prisma.service.ts, not through this URL.
//
// Prisma 7 no longer reads .env by itself; locally the variables come from
// .env, in the container from the environment.
import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'libraries/nestjs-libraries/src/database/prisma/schema.prisma',
  migrations: {
    path: 'libraries/nestjs-libraries/src/database/prisma/migrations',
    seed: 'pnpm dlx tsx prisma/seed.ts',
  },
  datasource: {
    // process.env, not env(): `prisma generate` runs at install and in the
    // image build, where no database is configured, and env() would throw.
    url: process.env.DATABASE_URL,
  },
});
