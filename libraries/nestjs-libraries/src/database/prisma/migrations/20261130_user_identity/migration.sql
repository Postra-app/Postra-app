-- Ways to sign in to an account with Google or Apple, so that one account can
-- have a password and Google (connected later) at the same time. The provider's
-- own id (`sub`) identifies the person, never the address.
CREATE TABLE "UserIdentity" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "Provider" NOT NULL,
    "sub" TEXT NOT NULL,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserIdentity_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "UserIdentity_userId_idx" ON "UserIdentity"("userId");

CREATE UNIQUE INDEX "UserIdentity_provider_sub_key" ON "UserIdentity"("provider", "sub");

ALTER TABLE "UserIdentity" ADD CONSTRAINT "UserIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every account made with Google or Apple gets its way in here as well. The
-- User columns stay as they are until the clean-up after the switch.
INSERT INTO "UserIdentity" ("id", "userId", "provider", "sub", "email", "createdAt")
SELECT gen_random_uuid()::text, "id", "providerName", "providerId", "email", "createdAt"
FROM "User"
WHERE "providerName" IN ('GOOGLE', 'APPLE')
  AND "providerId" IS NOT NULL
  AND "providerId" <> ''
ON CONFLICT ("provider", "sub") DO NOTHING;
