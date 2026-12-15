-- CreateEnum
CREATE TYPE "FinancialReviewStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS');

-- CreateEnum
CREATE TYPE "ReviewItemDisposition" AS ENUM ('OPEN', 'DEFERRED', 'DISMISSED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "ReviewActionType" AS ENUM ('ASSIGNMENT_SET', 'ASSIGNMENT_REVERSE', 'CATEGORY_BATCH_APPLY', 'CATEGORY_BATCH_REVERSE', 'RENT_PAYMENT_RECORD', 'RENT_PAYMENT_REVERSE', 'DEPOSIT_HELD_RECORD', 'DEPOSIT_HELD_REVERSE');

-- AlterTable
ALTER TABLE "InvoicePayment" ADD COLUMN     "reversedTransactionId" TEXT;

-- AlterTable
ALTER TABLE "SecurityDepositEvent" ADD COLUMN     "reversalReason" TEXT,
ADD COLUMN     "reversedAt" TIMESTAMP(3),
ADD COLUMN     "reversedBy" TEXT,
ADD COLUMN     "reversedTransactionId" TEXT;

-- CreateTable
CREATE TABLE "FinancialReview" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "accountIds" TEXT[],
    "status" "FinancialReviewStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "lastPreparedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancialReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewImportLink" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "importBatchId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewImportLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewItemState" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "itemType" TEXT NOT NULL,
    "disposition" "ReviewItemDisposition" NOT NULL DEFAULT 'OPEN',
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewItemState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewReceipt" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT,
    "userId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "actionType" "ReviewActionType" NOT NULL,
    "summary" TEXT NOT NULL,
    "targetIds" TEXT[],
    "beforeState" JSONB NOT NULL,
    "afterState" JSONB NOT NULL,
    "reversesReceiptId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FinancialReview_userId_status_updatedAt_idx" ON "FinancialReview"("userId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "FinancialReview_userId_periodStart_periodEnd_idx" ON "FinancialReview"("userId", "periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "ReviewImportLink_reviewId_idx" ON "ReviewImportLink"("reviewId");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewImportLink_reviewId_importBatchId_key" ON "ReviewImportLink"("reviewId", "importBatchId");

-- CreateIndex
CREATE INDEX "ReviewItemState_reviewId_disposition_idx" ON "ReviewItemState"("reviewId", "disposition");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewItemState_reviewId_itemKey_key" ON "ReviewItemState"("reviewId", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewReceipt_reversesReceiptId_key" ON "ReviewReceipt"("reversesReceiptId");

-- CreateIndex
CREATE INDEX "ReviewReceipt_userId_createdAt_idx" ON "ReviewReceipt"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ReviewReceipt_reviewId_createdAt_idx" ON "ReviewReceipt"("reviewId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewReceipt_userId_idempotencyKey_key" ON "ReviewReceipt"("userId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "ReviewImportLink" ADD CONSTRAINT "ReviewImportLink_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "FinancialReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewImportLink" ADD CONSTRAINT "ReviewImportLink_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewItemState" ADD CONSTRAINT "ReviewItemState_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "FinancialReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewReceipt" ADD CONSTRAINT "ReviewReceipt_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "FinancialReview"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewReceipt" ADD CONSTRAINT "ReviewReceipt_reversesReceiptId_fkey" FOREIGN KEY ("reversesReceiptId") REFERENCES "ReviewReceipt"("id") ON DELETE SET NULL ON UPDATE CASCADE;
