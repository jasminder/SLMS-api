-- Add credit (4 Dec 2026): a "Bank transfer" payment type and an optional "Received by" name on credit entries.
-- Additive only: existing rows and payment types are unchanged.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'BANK_TRANSFER';

ALTER TABLE "StudentCreditEntry" ADD COLUMN "receivedBy" TEXT;
