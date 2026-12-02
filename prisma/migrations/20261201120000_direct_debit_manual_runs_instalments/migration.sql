-- Direct debit: manual runs by the office + instalment plans on invoices. ADDITIVE ONLY: one enum, two tables,
-- two nullable columns on DirectDebitCharge. No existing row value changes.
-- Roll back: ALTER TABLE "DirectDebitCharge" DROP COLUMN "instalmentId", DROP COLUMN "runId";
--   DROP TABLE "InvoiceInstalment"; DROP TABLE "DirectDebitRun"; DROP TYPE "InvoiceInstalmentStatus";

-- CreateEnum
CREATE TYPE "InvoiceInstalmentStatus" AS ENUM ('UPCOMING', 'PROCESSING', 'PAID', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "InvoiceInstalment" (
    "id" SERIAL NOT NULL,
    "feePaymentId" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" "InvoiceInstalmentStatus" NOT NULL DEFAULT 'UPCOMING',
    "notes" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoiceInstalment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DirectDebitRun" (
    "id" SERIAL NOT NULL,
    "runBy" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "started" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DirectDebitRun_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "DirectDebitCharge" ADD COLUMN "instalmentId" INTEGER,
ADD COLUMN "runId" INTEGER;

-- CreateIndex
CREATE INDEX "InvoiceInstalment_feePaymentId_idx" ON "InvoiceInstalment"("feePaymentId");

-- CreateIndex
CREATE INDEX "InvoiceInstalment_status_dueDate_idx" ON "InvoiceInstalment"("status", "dueDate");

-- CreateIndex
CREATE INDEX "DirectDebitCharge_instalmentId_idx" ON "DirectDebitCharge"("instalmentId");

-- CreateIndex
CREATE INDEX "DirectDebitCharge_runId_idx" ON "DirectDebitCharge"("runId");

-- AddForeignKey
ALTER TABLE "InvoiceInstalment" ADD CONSTRAINT "InvoiceInstalment_feePaymentId_fkey" FOREIGN KEY ("feePaymentId") REFERENCES "FeePayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DirectDebitCharge" ADD CONSTRAINT "DirectDebitCharge_instalmentId_fkey" FOREIGN KEY ("instalmentId") REFERENCES "InvoiceInstalment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DirectDebitCharge" ADD CONSTRAINT "DirectDebitCharge_runId_fkey" FOREIGN KEY ("runId") REFERENCES "DirectDebitRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
