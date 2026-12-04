-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "idempotencyKey" UUID;

-- AlterTable
ALTER TABLE "Inquiry" ADD COLUMN     "idempotencyKey" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "Booking_tenantId_idempotencyKey_key" ON "Booking"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Inquiry_tenantId_idempotencyKey_key" ON "Inquiry"("tenantId", "idempotencyKey");

