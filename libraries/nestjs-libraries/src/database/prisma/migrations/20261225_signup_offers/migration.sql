-- Offer links: a plan free for some months for whoever signs up through the
-- link. Only adds a table and a nullable column, so the release before keeps
-- working on this database.

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "signupOffer" TEXT;

-- CreateTable
CREATE TABLE "SignupOffer" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "tier" "SubscriptionTier" NOT NULL,
    "months" INTEGER NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "organizationId" TEXT,

    CONSTRAINT "SignupOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SignupOffer_code_key" ON "SignupOffer"("code");

-- CreateIndex
CREATE INDEX "SignupOffer_organizationId_idx" ON "SignupOffer"("organizationId");

-- AddForeignKey
ALTER TABLE "SignupOffer" ADD CONSTRAINT "SignupOffer_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
