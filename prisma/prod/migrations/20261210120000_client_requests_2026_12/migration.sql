-- Client requests 2026-12 (docs/superpowers/plans/2026-12-10-client-requests-plan.md).
-- SQL Server differs from PostgreSQL/SQLite on two links, to avoid multiple
-- cascade paths: AppointmentItem.serviceId and TreatmentRecord.appointmentId are
-- NO ACTION. TreatmentMedia.storageKey is NVARCHAR(512) so its unique index fits
-- the key-size limit. Not executed against SQL Server in this change.
BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[Appointment] ADD [tierAtBooking] NVARCHAR(1000),
[tierDiscountPence] INT,
[tierDiscountPercent] INT;

-- AlterTable
ALTER TABLE [dbo].[PaymentRefund] ADD [note] NVARCHAR(1000);

-- AlterTable
ALTER TABLE [dbo].[SiteSettings] ADD [pendingResponseHours] INT NOT NULL CONSTRAINT [SiteSettings_pendingResponseHours_df] DEFAULT 24;

-- AlterTable
ALTER TABLE [dbo].[User] ADD [customerNotes] NVARCHAR(max),
[customerTier] NVARCHAR(1000) NOT NULL CONSTRAINT [User_customerTier_df] DEFAULT 'NONE',
[customerTierSetAt] DATETIME2,
[customerTierSetById] NVARCHAR(1000),
[mediaConsentAt] DATETIME2;

-- CreateTable
CREATE TABLE [dbo].[AppointmentItem] (
    [id] NVARCHAR(1000) NOT NULL,
    [appointmentId] NVARCHAR(1000) NOT NULL,
    [kind] NVARCHAR(1000) NOT NULL,
    [serviceId] NVARCHAR(1000),
    [label] NVARCHAR(1000) NOT NULL,
    [labelZh] NVARCHAR(1000),
    [pricePence] INT NOT NULL,
    [durationMin] INT NOT NULL CONSTRAINT [AppointmentItem_durationMin_df] DEFAULT 0,
    [reason] NVARCHAR(1000),
    [addedById] NVARCHAR(1000),
    [removedAt] DATETIME2,
    [removedById] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [AppointmentItem_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [AppointmentItem_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[AppointmentPayment] (
    [id] NVARCHAR(1000) NOT NULL,
    [appointmentId] NVARCHAR(1000) NOT NULL,
    [amountPence] INT NOT NULL,
    [method] NVARCHAR(1000) NOT NULL,
    [note] NVARCHAR(1000),
    [takenById] NVARCHAR(1000),
    [voidedAt] DATETIME2,
    [voidedById] NVARCHAR(1000),
    [voidReason] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [AppointmentPayment_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [AppointmentPayment_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[TreatmentRecord] (
    [id] NVARCHAR(1000) NOT NULL,
    [userId] NVARCHAR(1000) NOT NULL,
    [appointmentId] NVARCHAR(1000),
    [stylistId] NVARCHAR(1000),
    [date] DATETIME2 NOT NULL,
    [summary] NVARCHAR(max),
    [formula] NVARCHAR(max),
    [notes] NVARCHAR(max),
    [createdById] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [TreatmentRecord_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [TreatmentRecord_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[TreatmentMedia] (
    [id] NVARCHAR(1000) NOT NULL,
    [recordId] NVARCHAR(1000) NOT NULL,
    [storageKey] NVARCHAR(512) NOT NULL,
    [kind] NVARCHAR(1000) NOT NULL,
    [mimeType] NVARCHAR(1000) NOT NULL,
    [bytes] INT NOT NULL,
    [width] INT,
    [height] INT,
    [durationSec] INT,
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [TreatmentMedia_status_df] DEFAULT 'PENDING',
    [createdById] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [TreatmentMedia_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [deletedAt] DATETIME2,
    CONSTRAINT [TreatmentMedia_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [TreatmentMedia_storageKey_key] UNIQUE NONCLUSTERED ([storageKey])
);

-- CreateTable
CREATE TABLE [dbo].[EmailVerificationCode] (
    [id] NVARCHAR(1000) NOT NULL,
    [userId] NVARCHAR(1000) NOT NULL,
    [codeHash] VARCHAR(64) NOT NULL,
    [expiresAt] DATETIME2 NOT NULL,
    [attempts] INT NOT NULL CONSTRAINT [EmailVerificationCode_attempts_df] DEFAULT 0,
    [consumedAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [EmailVerificationCode_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [EmailVerificationCode_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [AppointmentItem_appointmentId_idx] ON [dbo].[AppointmentItem]([appointmentId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [AppointmentPayment_appointmentId_idx] ON [dbo].[AppointmentPayment]([appointmentId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [AppointmentPayment_createdAt_idx] ON [dbo].[AppointmentPayment]([createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [TreatmentRecord_userId_date_idx] ON [dbo].[TreatmentRecord]([userId], [date]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [TreatmentMedia_recordId_idx] ON [dbo].[TreatmentMedia]([recordId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EmailVerificationCode_userId_createdAt_idx] ON [dbo].[EmailVerificationCode]([userId], [createdAt]);

-- AddForeignKey
ALTER TABLE [dbo].[AppointmentItem] ADD CONSTRAINT [AppointmentItem_appointmentId_fkey] FOREIGN KEY ([appointmentId]) REFERENCES [dbo].[Appointment]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[AppointmentItem] ADD CONSTRAINT [AppointmentItem_serviceId_fkey] FOREIGN KEY ([serviceId]) REFERENCES [dbo].[Service]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[AppointmentPayment] ADD CONSTRAINT [AppointmentPayment_appointmentId_fkey] FOREIGN KEY ([appointmentId]) REFERENCES [dbo].[Appointment]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[TreatmentRecord] ADD CONSTRAINT [TreatmentRecord_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[TreatmentRecord] ADD CONSTRAINT [TreatmentRecord_appointmentId_fkey] FOREIGN KEY ([appointmentId]) REFERENCES [dbo].[Appointment]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[TreatmentRecord] ADD CONSTRAINT [TreatmentRecord_stylistId_fkey] FOREIGN KEY ([stylistId]) REFERENCES [dbo].[Stylist]([id]) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[TreatmentMedia] ADD CONSTRAINT [TreatmentMedia_recordId_fkey] FOREIGN KEY ([recordId]) REFERENCES [dbo].[TreatmentRecord]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[EmailVerificationCode] ADD CONSTRAINT [EmailVerificationCode_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
