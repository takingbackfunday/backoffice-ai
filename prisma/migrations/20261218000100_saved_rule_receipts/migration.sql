CREATE TABLE "SavedRuleChangeReceipt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "requestDigest" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "beforeRevision" TEXT,
    "afterRevision" TEXT,
    "approvalChannel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SavedRuleChangeReceipt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SavedRuleChangeReceipt_userId_requestId_key"
    ON "SavedRuleChangeReceipt"("userId", "requestId");
CREATE INDEX "SavedRuleChangeReceipt_createdAt_idx"
    ON "SavedRuleChangeReceipt"("createdAt");
