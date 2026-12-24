-- CreateEnum
CREATE TYPE "ReviewConfirmationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CONSUMED', 'EXPIRED');

-- AlterEnum
ALTER TYPE "ReviewActionType" ADD VALUE 'DISPOSITION_SET';

-- CreateTable
CREATE TABLE "ReviewConfirmation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT,
    "status" "ReviewConfirmationStatus" NOT NULL DEFAULT 'PENDING',
    "itemType" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "itemVersion" TEXT NOT NULL,
    "actionKind" TEXT NOT NULL,
    "disposition" TEXT,
    "targetCategoryId" TEXT,
    "projectId" TEXT,
    "bindingHash" TEXT NOT NULL,
    "previewHash" TEXT NOT NULL,
    "boundState" JSONB NOT NULL,
    "receiptId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewConfirmation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReviewConfirmation_userId_status_expiresAt_idx" ON "ReviewConfirmation"("userId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "ReviewConfirmation_reviewId_itemKey_idx" ON "ReviewConfirmation"("reviewId", "itemKey");
