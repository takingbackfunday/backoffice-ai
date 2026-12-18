-- Stage C C1 (HA-P1–P6, HA-D4): proactive monitoring & cadence.
-- Additive only: MonitorType / MonitorStatus enums plus ProactiveMonitor /
-- MonitorFinding tables. No data backfill, no role changes, no account migration.
-- Rehearsed on disposable stagec_test only; NOT applied to production.

-- CreateEnum
CREATE TYPE "MonitorType" AS ENUM ('RENT_CHECK', 'SAVED_QUESTION', 'REVIEW_CADENCE');

-- CreateEnum
CREATE TYPE "MonitorStatus" AS ENUM ('ACTIVE', 'PAUSED', 'SNOOZED', 'DISMISSED');

-- CreateTable
CREATE TABLE "ProactiveMonitor" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "MonitorType" NOT NULL,
    "status" "MonitorStatus" NOT NULL DEFAULT 'ACTIVE',
    "config" JSONB NOT NULL,
    "snoozedUntil" TIMESTAMP(3),
    "lastEvaluatedAt" TIMESTAMP(3),
    "lastFindingHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProactiveMonitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonitorFinding" (
    "id" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "dismissedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitorFinding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProactiveMonitor_userId_status_idx" ON "ProactiveMonitor"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "MonitorFinding_monitorId_dedupKey_key" ON "MonitorFinding"("monitorId", "dedupKey");

-- CreateIndex
CREATE INDEX "MonitorFinding_userId_createdAt_idx" ON "MonitorFinding"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "MonitorFinding" ADD CONSTRAINT "MonitorFinding_monitorId_fkey" FOREIGN KEY ("monitorId") REFERENCES "ProactiveMonitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
