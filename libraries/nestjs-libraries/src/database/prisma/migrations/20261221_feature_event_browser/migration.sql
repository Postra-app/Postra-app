-- The kind of browser a feature was used from (`ios:safari`,
-- `android:in-app-instagram`, `ios:app`), so the channel connection funnel
-- can tell a regular browser from one built into another app. Only adds a
-- nullable column, so the release before keeps working on this database.

-- AlterTable
ALTER TABLE "FeatureEvent" ADD COLUMN "browser" TEXT;
