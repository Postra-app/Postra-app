-- One row per OAuth access token, so that one app approved by one person for
-- one organisation can hold several working tokens. Before this, signing in
-- again with the same app and account replaced the only token, and whatever
-- used the old one got 401 from then on.
CREATE TABLE "OAuthAccessToken" (
    "id" TEXT NOT NULL,
    "authorizationId" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OAuthAccessToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OAuthAccessToken_accessToken_key" ON "OAuthAccessToken"("accessToken");

CREATE INDEX "OAuthAccessToken_authorizationId_createdAt_idx" ON "OAuthAccessToken"("authorizationId", "createdAt");

ALTER TABLE "OAuthAccessToken" ADD CONSTRAINT "OAuthAccessToken_authorizationId_fkey" FOREIGN KEY ("authorizationId") REFERENCES "OAuthAuthorization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every token issued so far moves along. The old column stays as it is until
-- the clean-up after the switch: an instance still on the previous release
-- reads and writes only that column while the new one starts.
INSERT INTO "OAuthAccessToken" ("id", "authorizationId", "accessToken", "createdAt")
SELECT gen_random_uuid()::text, "id", "accessToken", "updatedAt"
FROM "OAuthAuthorization"
WHERE "accessToken" IS NOT NULL
ON CONFLICT ("accessToken") DO NOTHING;
