-- Indexes that repeated another index of the same table, column for column.
-- Every write kept both up to date; nothing read the second one.

-- A separate index on a column that already has a unique index or is the
-- primary key.
DROP INDEX IF EXISTS "BrandKit_organizationId_idx";
DROP INDEX IF EXISTS "OAuthApp_clientId_idx";
DROP INDEX IF EXISTS "SocialMediaAgency_userId_idx";
DROP INDEX IF EXISTS "SocialMediaAgency_id_idx";
DROP INDEX IF EXISTS "Subscription_organizationId_idx";

-- A unique index on exactly the columns of the primary key.
DROP INDEX IF EXISTS "IntegrationsWebhooks_integrationId_webhookId_key";
DROP INDEX IF EXISTS "TagsPosts_postId_tagId_key";

-- Mastra creates its own indexes at startup (CREATE INDEX IF NOT EXISTS,
-- named without the schema prefix). The first migration had created the same
-- indexes under "public_..." names, so a running database held each twice.
-- Where Mastra's index exists, ours goes; on a new database, where Mastra
-- has not started yet, ours takes Mastra's name and Mastra finds it.
DO $$
DECLARE
  pair TEXT[];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ['public_mastra_ai_spans_name_idx', 'mastra_ai_spans_name_idx'],
    ['public_mastra_ai_spans_parentspanid_startedat_idx', 'mastra_ai_spans_parentspanid_startedat_idx'],
    ['public_mastra_ai_spans_spantype_startedat_idx', 'mastra_ai_spans_spantype_startedat_idx'],
    ['public_mastra_ai_spans_traceid_startedat_idx', 'mastra_ai_spans_traceid_startedat_idx'],
    ['public_mastra_messages_thread_id_createdat_idx', 'mastra_messages_thread_id_createdat_idx'],
    ['public_mastra_scores_trace_id_span_id_created_at_idx', 'mastra_scores_trace_id_span_id_created_at_idx'],
    ['public_mastra_threads_resourceid_createdat_idx', 'mastra_threads_resourceid_createdat_idx']
  ]
  LOOP
    IF to_regclass(format('%I', pair[1])) IS NULL THEN
      CONTINUE;
    ELSIF to_regclass(format('%I', pair[2])) IS NULL THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', pair[1], pair[2]);
    ELSE
      EXECUTE format('DROP INDEX %I', pair[1]);
    END IF;
  END LOOP;
END $$;
