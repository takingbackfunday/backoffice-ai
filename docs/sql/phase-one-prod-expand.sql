-- Phase 1 production schema expansion (Close Velocity / Deposit Lifecycle / Period Locks).
-- Generated with `prisma migrate diff` from f7c1560 to the Phase 1 datamodel, then
-- adjusted for production state: `docs/sql/workspace-accounting-role-expand.sql`
-- was already applied, so the "WorkspaceAccountingRole" enum and the nullable
-- "Project"."accountingRole" column already exist and contain NULL rows.
-- Everything else is strictly additive and backward-compatible with the
-- currently running release. Intentionally non-idempotent: unexpected schema
-- state must stop the rollout. Apply with a client that stops on the first error.
-- Run `docs/sql/period-lock-guard.sql` immediately after this file.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- CreateEnum
CREATE TYPE "SecurityDepositEventKind" AS ENUM ('OPENING_BALANCE', 'HELD', 'RETURNED', 'RETAINED_AS_INCOME', 'APPLIED_TO_RENT', 'TRANSFERRED_OUT', 'TRANSFERRED_IN');

-- CreateEnum
CREATE TYPE "AllocationBatchState" AS ENUM ('PENDING', 'APPLIED', 'DISCARDED', 'REVERTED');

-- Project accounting role: enum and nullable column already exist in production.
-- Backfill NULL rows, then enforce the datamodel default and NOT NULL constraint.
UPDATE public."Project"
SET "accountingRole" = 'SHARED_OVERHEAD'
WHERE "isDefault" = true AND "accountingRole" IS NULL;

UPDATE public."Project"
SET "accountingRole" = 'STANDARD'
WHERE "accountingRole" IS NULL;

ALTER TABLE public."Project"
ALTER COLUMN "accountingRole" SET DEFAULT 'STANDARD',
ALTER COLUMN "accountingRole" SET NOT NULL;

-- AlterTable
ALTER TABLE "AllocationSet" ADD COLUMN     "batchId" UUID,
ADD COLUMN     "derivedCategoryId" TEXT,
ADD COLUMN     "derivedWorkspaceId" TEXT;

-- AlterTable
ALTER TABLE "FinancialStatementSet" ADD COLUMN     "varianceNotes" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "SecurityDepositEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "kind" "SecurityDepositEventKind" NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "transactionId" TEXT,
    "pairedEventId" TEXT,
    "evidence" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecurityDepositEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AllocationBatch" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "closeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "payloadVersion" INTEGER NOT NULL,
    "reviewVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "selectedCount" INTEGER NOT NULL,
    "exceptionCount" INTEGER NOT NULL,
    "state" "AllocationBatchState" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgeAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,
    "revertedAt" TIMESTAMP(3),

    CONSTRAINT "AllocationBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetiredAllocationBatchRequest" (
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,

    CONSTRAINT "RetiredAllocationBatchRequest_pkey" PRIMARY KEY ("userId","requestId")
);

-- CreateTable
CREATE TABLE "PeriodLock" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lockedThroughDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PeriodLock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeriodLockEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousDate" DATE,
    "newDate" DATE,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PeriodLockEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeriodLockEpoch" (
    "userId" TEXT NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "PeriodLockEpoch_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "SecurityDepositEvent_transactionId_key" ON "SecurityDepositEvent"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "SecurityDepositEvent_pairedEventId_key" ON "SecurityDepositEvent"("pairedEventId");

-- CreateIndex
CREATE INDEX "SecurityDepositEvent_userId_leaseId_date_idx" ON "SecurityDepositEvent"("userId", "leaseId", "date");

-- CreateIndex
CREATE INDEX "SecurityDepositEvent_userId_projectId_date_idx" ON "SecurityDepositEvent"("userId", "projectId", "date");

-- CreateIndex
CREATE INDEX "AllocationBatch_closeId_createdAt_idx" ON "AllocationBatch"("closeId", "createdAt");

-- CreateIndex
CREATE INDEX "AllocationBatch_userId_createdAt_idx" ON "AllocationBatch"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AllocationBatch_purgeAt_id_idx" ON "AllocationBatch"("purgeAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationBatch_userId_requestId_key" ON "AllocationBatch"("userId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodLock_userId_key" ON "PeriodLock"("userId");

-- CreateIndex
CREATE INDEX "PeriodLockEvent_userId_createdAt_idx" ON "PeriodLockEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AllocationSet_batchId_idx" ON "AllocationSet"("batchId");

-- AddForeignKey
ALTER TABLE "SecurityDepositEvent" ADD CONSTRAINT "SecurityDepositEvent_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "Lease"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityDepositEvent" ADD CONSTRAINT "SecurityDepositEvent_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
