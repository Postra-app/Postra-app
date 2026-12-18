-- "How you write": the customer's writing style on their Brand Kit.
-- Only adds nullable columns (and one with a default), so the image that
-- runs before this migration keeps working against the new table.
ALTER TABLE "BrandKit" ADD COLUMN "styleNotes" TEXT;
ALTER TABLE "BrandKit" ADD COLUMN "styleSamples" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "BrandKit" ADD COLUMN "styleFileName" TEXT;
ALTER TABLE "BrandKit" ADD COLUMN "styleFileText" TEXT;
ALTER TABLE "BrandKit" ADD COLUMN "style" TEXT;
ALTER TABLE "BrandKit" ADD COLUMN "styleUpdatedAt" TIMESTAMP(3);
