-- The language Postra speaks to a user in: saved at sign-up and when they pick
-- another. Empty for every existing row, which keeps today's behaviour.
-- Additive.
ALTER TABLE "User" ADD COLUMN "language" TEXT;
