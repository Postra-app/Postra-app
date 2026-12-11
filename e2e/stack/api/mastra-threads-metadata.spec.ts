import { expect, test } from '@playwright/test';
import { database } from '../helpers';

// Mastra keeps thread metadata as jsonb and indexes it with GIN
// (jsonb_path_ops). Ours was text, so the index failed on every boot and
// lookups by metadata scanned the table (E2E-11-514).
const prisma = database();
test.afterAll(() => prisma.$disconnect());

test('mastra_threads.metadata is jsonb and has the GIN index Mastra expects', async () => {
  const [column] = await prisma.$queryRawUnsafe<{ data_type: string }[]>(
    `SELECT data_type FROM information_schema.columns WHERE table_name = 'mastra_threads' AND column_name = 'metadata'`
  );
  expect(column.data_type).toBe('jsonb');

  const indexes = await prisma.$queryRawUnsafe<{ indexdef: string }[]>(
    `SELECT indexdef FROM pg_indexes WHERE tablename = 'mastra_threads' AND indexname = 'mastra_threads_metadata_gin_idx'`
  );
  expect(indexes).toHaveLength(1);
  expect(indexes[0].indexdef).toMatch(/USING gin \(metadata jsonb_path_ops\)/);
});
