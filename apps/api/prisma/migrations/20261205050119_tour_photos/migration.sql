-- CreateTable
CREATE TABLE "TourPhoto" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "packageId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "confirmedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TourPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TourPhoto_key_key" ON "TourPhoto"("key");

-- CreateIndex
CREATE INDEX "TourPhoto_tenantId_packageId_position_idx" ON "TourPhoto"("tenantId", "packageId", "position");

-- AddForeignKey
ALTER TABLE "TourPhoto" ADD CONSTRAINT "TourPhoto_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TourPhoto" ADD CONSTRAINT "TourPhoto_tenantId_packageId_fkey" FOREIGN KEY ("tenantId", "packageId") REFERENCES "Package"("tenantId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- The file of a photo lives under its own business and tour, whatever the API sends.
ALTER TABLE "TourPhoto" ADD CONSTRAINT "TourPhoto_key_within_tour"
  CHECK ("key" LIKE 'tenants/' || "tenantId" || '/tours/' || "packageId" || '/%');

-- Same list as photoContentTypeSchema in packages/shared; change both together.
ALTER TABLE "TourPhoto" ADD CONSTRAINT "TourPhoto_content_type"
  CHECK ("contentType" IN ('image/jpeg', 'image/png', 'image/webp'));

ALTER TABLE "TourPhoto" ADD CONSTRAINT "TourPhoto_bytes_positive" CHECK ("bytes" > 0);

ALTER TABLE "TourPhoto" ADD CONSTRAINT "TourPhoto_position_not_negative" CHECK ("position" >= 0);
