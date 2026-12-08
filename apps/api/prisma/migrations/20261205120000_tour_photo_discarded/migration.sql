-- A refused or removed photo is hidden but kept until the sweep, which removes its file again: the
-- upload link it was given may still put one there.
ALTER TABLE "TourPhoto" ADD COLUMN "discardedAt" TIMESTAMPTZ(3);

ALTER TABLE "TourPhoto" ADD CONSTRAINT "TourPhoto_discarded_not_shown"
  CHECK ("discardedAt" IS NULL OR "confirmedAt" IS NULL);
