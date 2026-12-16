-- What each organisation paid and cost in a month (CustomerMonth in
-- schema.prisma). A new table only: nothing existing changes.
-- CreateTable
CREATE TABLE "CustomerMonth" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "organizationId" TEXT,
    "kind" TEXT NOT NULL,
    "plan" TEXT,
    "incomePence" INTEGER NOT NULL DEFAULT 0,
    "refundedPence" INTEGER NOT NULL DEFAULT 0,
    "feePence" INTEGER NOT NULL DEFAULT 0,
    "paysPence" INTEGER NOT NULL DEFAULT 0,
    "aiTextUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "aiImagesUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "aiVideosUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "xPosts" INTEGER NOT NULL DEFAULT 0,
    "xUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "storageMb" INTEGER NOT NULL DEFAULT 0,
    "usdPerGbp" DOUBLE PRECISION NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerMonth_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomerMonth_organizationId_idx" ON "CustomerMonth"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerMonth_month_organizationId_key" ON "CustomerMonth"("month", "organizationId");

-- AddForeignKey
ALTER TABLE "CustomerMonth" ADD CONSTRAINT "CustomerMonth_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

