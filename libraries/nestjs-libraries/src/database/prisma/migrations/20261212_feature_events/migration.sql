-- One customer use of a feature and whether it worked (FeatureEvent in
-- schema.prisma). A new table only: nothing existing changes.
CREATE TABLE "FeatureEvent" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "feature" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "code" TEXT,
    "durationMs" INTEGER,
    "client" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'server',
    "provider" TEXT,
    "organizationId" TEXT,
    "userId" TEXT,
    "traceId" TEXT,

    CONSTRAINT "FeatureEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FeatureEvent_createdAt_idx" ON "FeatureEvent"("createdAt");
CREATE INDEX "FeatureEvent_feature_createdAt_idx" ON "FeatureEvent"("feature", "createdAt");
CREATE INDEX "FeatureEvent_outcome_createdAt_idx" ON "FeatureEvent"("outcome", "createdAt");
CREATE INDEX "FeatureEvent_organizationId_createdAt_idx" ON "FeatureEvent"("organizationId", "createdAt");
