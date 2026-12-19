-- Step 2 of 2: OAuth access tokens live in "OAuthAccessToken" only. Since
-- 20261218_oauth_token_column_unused no release reads or writes the old
-- single-token column, and that migration moved the last tokens out of it.
-- The index on it goes with the column.
ALTER TABLE "OAuthAuthorization" DROP COLUMN IF EXISTS "accessToken";
