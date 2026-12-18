-- Stage C C2 (HA-F8 full): statement-interval coverage evidence.
-- Additive only. ImportStatementHeader stores statement-declared interval
-- evidence per ImportBatch (period defaults to NULL = unknown, never inferred
-- from transaction dates).
-- Owner-confirmed tier dropped from v1 per owner decision 2026-12-17:
-- OwnerCoverageConfirmation model and its CREATE TABLE / indexes are removed.
-- The reconciled tier covers genuine TaxClose OWNER_ATTESTED attestation.
-- This migration is rehearsed on a disposable database only and is NOT
-- finalized for production.
-- NOTE: schema.prisma also carries unmigrated C1 blocks (MonitorType,
-- MonitorStatus, ProactiveMonitor, MonitorFinding) from another workstream;
-- they are deliberately excluded here and must migrate in their own workstream.

-- CreateTable
CREATE TABLE "ImportStatementHeader" (
    "id" TEXT NOT NULL,
    "importBatchId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "periodStart" DATE,
    "periodEnd" DATE,
    "currency" TEXT,
    "declaredOpeningBalance" DECIMAL(14,2),
    "declaredClosingBalance" DECIMAL(14,2),
    "declaredTotals" JSONB,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportStatementHeader_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ImportStatementHeader_importBatchId_key" ON "ImportStatementHeader"("importBatchId");

-- CreateIndex
CREATE INDEX "ImportStatementHeader_accountId_periodStart_idx" ON "ImportStatementHeader"("accountId", "periodStart");

-- AddForeignKey
ALTER TABLE "ImportStatementHeader" ADD CONSTRAINT "ImportStatementHeader_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
