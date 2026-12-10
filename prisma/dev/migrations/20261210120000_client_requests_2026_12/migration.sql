-- Client requests 2026-12 (docs/superpowers/plans/2026-12-10-client-requests-plan.md).
-- No backfill: an appointment with no BOOKED item is billed from priceAtBooking.

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN "tierAtBooking" TEXT;
ALTER TABLE "Appointment" ADD COLUMN "tierDiscountPence" INTEGER;
ALTER TABLE "Appointment" ADD COLUMN "tierDiscountPercent" INTEGER;

-- AlterTable
ALTER TABLE "PaymentRefund" ADD COLUMN "note" TEXT;

-- AlterTable
ALTER TABLE "SiteSettings" ADD COLUMN "pendingResponseHours" INTEGER NOT NULL DEFAULT 24;

-- AlterTable
ALTER TABLE "User" ADD COLUMN "customerNotes" TEXT;
ALTER TABLE "User" ADD COLUMN "customerTier" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "User" ADD COLUMN "customerTierSetAt" DATETIME;
ALTER TABLE "User" ADD COLUMN "customerTierSetById" TEXT;
ALTER TABLE "User" ADD COLUMN "mediaConsentAt" DATETIME;

-- CreateTable
CREATE TABLE "AppointmentItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "appointmentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "serviceId" TEXT,
    "label" TEXT NOT NULL,
    "labelZh" TEXT,
    "pricePence" INTEGER NOT NULL,
    "durationMin" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "addedById" TEXT,
    "removedAt" DATETIME,
    "removedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AppointmentItem_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AppointmentItem_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AppointmentPayment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "appointmentId" TEXT NOT NULL,
    "amountPence" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "note" TEXT,
    "takenById" TEXT,
    "voidedAt" DATETIME,
    "voidedById" TEXT,
    "voidReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AppointmentPayment_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TreatmentRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "appointmentId" TEXT,
    "stylistId" TEXT,
    "date" DATETIME NOT NULL,
    "summary" TEXT,
    "formula" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TreatmentRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TreatmentRecord_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "TreatmentRecord_stylistId_fkey" FOREIGN KEY ("stylistId") REFERENCES "Stylist" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TreatmentMedia" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "recordId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "durationSec" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" DATETIME,
    CONSTRAINT "TreatmentMedia_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "TreatmentRecord" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EmailVerificationCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailVerificationCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AppointmentItem_appointmentId_idx" ON "AppointmentItem"("appointmentId");

-- CreateIndex
CREATE INDEX "AppointmentPayment_appointmentId_idx" ON "AppointmentPayment"("appointmentId");

-- CreateIndex
CREATE INDEX "AppointmentPayment_createdAt_idx" ON "AppointmentPayment"("createdAt");

-- CreateIndex
CREATE INDEX "TreatmentRecord_userId_date_idx" ON "TreatmentRecord"("userId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "TreatmentMedia_storageKey_key" ON "TreatmentMedia"("storageKey");

-- CreateIndex
CREATE INDEX "TreatmentMedia_recordId_idx" ON "TreatmentMedia"("recordId");

-- CreateIndex
CREATE INDEX "EmailVerificationCode_userId_createdAt_idx" ON "EmailVerificationCode"("userId", "createdAt");
