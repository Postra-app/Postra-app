-- "Ask for approval" links for a client without an account. Only adds a table and
-- an enum, so the release before keeps working on this database.

-- CreateEnum
CREATE TYPE "PostReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'CHANGES_REQUESTED');

-- CreateTable
CREATE TABLE "PostReview" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "status" "PostReviewStatus" NOT NULL DEFAULT 'PENDING',
    "scheduleOnApproval" BOOLEAN NOT NULL DEFAULT false,
    "reviewerName" TEXT,
    "note" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "PostReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PostReview_tokenHash_key" ON "PostReview"("tokenHash");

-- CreateIndex
CREATE INDEX "PostReview_organizationId_idx" ON "PostReview"("organizationId");

-- CreateIndex
CREATE INDEX "PostReview_postId_idx" ON "PostReview"("postId");

-- CreateIndex
CREATE INDEX "PostReview_createdById_idx" ON "PostReview"("createdById");

-- AddForeignKey
ALTER TABLE "PostReview" ADD CONSTRAINT "PostReview_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostReview" ADD CONSTRAINT "PostReview_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostReview" ADD CONSTRAINT "PostReview_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

