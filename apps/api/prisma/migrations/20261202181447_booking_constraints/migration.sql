-- CreateIndex
CREATE INDEX "Booking_tenantId_createdAt_idx" ON "Booking"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Inquiry_tenantId_createdAt_idx" ON "Inquiry"("tenantId", "createdAt");

-- Same pattern as slugSchema in packages/shared; change both together.
ALTER TABLE "Package" ADD CONSTRAINT "Package_slug_format"
  CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

ALTER TABLE "Booking" ADD CONSTRAINT "Booking_total_not_negative"
  CHECK ("totalCents" >= 0);
