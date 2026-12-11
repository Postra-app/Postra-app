-- Mastra declares mastra_threads.metadata as jsonb and builds a GIN index on
-- it (jsonb_path_ops) at startup. The column came over from upstream as
-- text, so every boot logged "operator class jsonb_path_ops does not accept
-- data type text" and thread lookups by metadata ran without the index.
-- Mastra reads the column either way (it parses a string, takes an object
-- as it is). Every stored value parsed as JSON on production before this
-- ran (184 of 267 rows set, 0 invalid, 11 Dec 2026).
ALTER TABLE "mastra_threads" ALTER COLUMN "metadata" TYPE JSONB USING "metadata"::jsonb;

-- Same name and definition Mastra uses, so its own CREATE INDEX IF NOT
-- EXISTS finds it.
CREATE INDEX IF NOT EXISTS "mastra_threads_metadata_gin_idx" ON "mastra_threads" USING GIN ("metadata" jsonb_path_ops);
