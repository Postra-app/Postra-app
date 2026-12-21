-- Two labels for the channel connection funnel: the kind of browser a feature
-- was used from (`ios:safari`, `android:in-app-instagram`, `ios:app`), to
-- tell a regular browser from one built into another app, and the flow a
-- step of connecting a channel belongs to (a hash of the flow's state), so
-- two attempts of one account are not mixed up. Only adds nullable columns,
-- so the release before keeps working on this database.

-- AlterTable
ALTER TABLE "FeatureEvent" ADD COLUMN "browser" TEXT;
ALTER TABLE "FeatureEvent" ADD COLUMN "flow" TEXT;
