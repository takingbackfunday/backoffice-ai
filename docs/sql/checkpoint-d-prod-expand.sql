CREATE TYPE "ReceiptSource" AS ENUM ('UPLOAD', 'EMAIL', 'CAPTURE');
CREATE TYPE "InboundEmailStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'DONE', 'IGNORED', 'FAILED');
CREATE TYPE "SenderTrust" AS ENUM ('OWNER_VERIFIED', 'UNVERIFIED');
CREATE TYPE "BillSource" AS ENUM ('WORK_ORDER', 'MANUAL', 'EMAIL');
CREATE TABLE "InboundReceiptAlias" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenCipher" TEXT NOT NULL,
    "previousTokenHash" TEXT,
    "previousValidUntil" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InboundReceiptAlias_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "InboundEmail" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "providerEmailId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "subject" TEXT,
    "senderTrust" "SenderTrust" NOT NULL,
    "status" "InboundEmailStatus" NOT NULL DEFAULT 'RECEIVED',
    "ignoredReason" TEXT,
    "attachmentCount" INTEGER NOT NULL DEFAULT 0,
    "receiptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InboundEmail_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InboundReceiptAlias_userId_key" ON "InboundReceiptAlias"("userId");
CREATE UNIQUE INDEX "InboundReceiptAlias_tokenHash_key" ON "InboundReceiptAlias"("tokenHash");
CREATE UNIQUE INDEX "InboundReceiptAlias_previousTokenHash_key" ON "InboundReceiptAlias"("previousTokenHash");
CREATE UNIQUE INDEX "InboundEmail_providerEmailId_key" ON "InboundEmail"("providerEmailId");
CREATE INDEX "InboundEmail_userId_receivedAt_idx" ON "InboundEmail"("userId", "receivedAt");
ALTER TABLE "Receipt" ADD COLUMN "inboundEmailId" TEXT, ADD COLUMN "originalFileKey" TEXT, ADD COLUMN "source" "ReceiptSource" NOT NULL DEFAULT 'UPLOAD';
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_inboundEmailId_fkey" FOREIGN KEY ("inboundEmailId") REFERENCES "InboundEmail"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Bill" ADD COLUMN "projectId" TEXT, ADD COLUMN "source" "BillSource" NOT NULL DEFAULT 'WORK_ORDER', ADD COLUMN "userId" TEXT;
UPDATE "Bill" b SET "userId" = w."userId" FROM "WorkOrder" w WHERE b."workOrderId" = w.id;
UPDATE "Bill" b SET "userId" = v."userId" FROM "Vendor" v WHERE b."vendorId" = v.id AND b."userId" IS NULL;
UPDATE "Bill" b SET "projectId" = w."workspaceId" FROM "WorkOrder" w WHERE b."workOrderId" = w.id;
ALTER TABLE "Bill" ALTER COLUMN "userId" SET NOT NULL, ALTER COLUMN "workOrderId" DROP NOT NULL;
CREATE INDEX "Bill_userId_status_idx" ON "Bill"("userId", "status");
CREATE INDEX "Bill_projectId_idx" ON "Bill"("projectId");
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
