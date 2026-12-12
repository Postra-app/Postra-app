-- Mastra declares mastra_threads.metadata as jsonb and builds a GIN index on
-- it (jsonb_path_ops) at startup. The column came over from upstream as
-- text, so every boot logged "operator class jsonb_path_ops does not accept
-- data type text" and thread lookups by metadata ran without the index.
-- Mastra reads the column either way (it parses a string, takes an object
-- as it is). Mastra only ever writes JSON there, so every stored value
-- converts; a value that does not stops the migration instead of losing data.
ALTER TABLE "mastra_threads" ALTER COLUMN "metadata" TYPE JSONB USING "metadata"::jsonb;

-- Same name and definition Mastra uses, so its own CREATE INDEX IF NOT
-- EXISTS finds it.
CREATE INDEX IF NOT EXISTS "mastra_threads_metadata_gin_idx" ON "mastra_threads" USING GIN ("metadata" jsonb_path_ops);
