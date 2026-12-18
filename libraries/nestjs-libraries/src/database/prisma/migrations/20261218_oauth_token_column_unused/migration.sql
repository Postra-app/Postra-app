-- From this release the code reads and writes OAuth access tokens only in
-- "OAuthAccessToken"; "OAuthAuthorization"."accessToken" stays in the table
-- for the release before, which still reads it during the rollout and from a
-- rollback image, and is dropped in the next step. No schema change here.

-- Any token that is still only in the old column moves along (the
-- 20261206_oauth_access_tokens migration copied them once; this is the same
-- copy again, for one issued since by an instance on an older release).
INSERT INTO "OAuthAccessToken" ("id", "authorizationId", "accessToken", "createdAt")
SELECT gen_random_uuid()::text, "id", "accessToken", "updatedAt"
FROM "OAuthAuthorization"
WHERE "accessToken" IS NOT NULL
  AND "revokedAt" IS NULL
ON CONFLICT ("accessToken") DO NOTHING;

-- A revoked grant's old token is dead. The previous release cleared it when
-- the same app was approved again; this release no longer touches the
-- column, so it is cleared now, or an instance on the previous release would
-- accept that token again after a new approval.
UPDATE "OAuthAuthorization"
SET "accessToken" = NULL
WHERE "revokedAt" IS NOT NULL
  AND "accessToken" IS NOT NULL;
