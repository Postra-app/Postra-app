-- When the organisation was sent the welcome mail ("six things worth
-- knowing"). It goes out once, at the start of a trial or with the first
-- payment; empty means not sent yet.
ALTER TABLE "Organization" ADD COLUMN "welcomeMailAt" TIMESTAMP(3);
