-- CreateTable
CREATE TABLE "FinanceExportSnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scopeFingerprint" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "label" TEXT,
    "builderVersion" TEXT NOT NULL,
    "scope" JSONB NOT NULL,
    "previewHash" TEXT NOT NULL,
    "workbookHash" TEXT NOT NULL,
    "workbook" BYTEA NOT NULL,
    "workbookSizeBytes" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceExportSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinanceExportSnapshot_userId_scopeFingerprint_revision_key" ON "FinanceExportSnapshot"("userId", "scopeFingerprint", "revision");

-- CreateIndex
CREATE INDEX "FinanceExportSnapshot_userId_createdAt_idx" ON "FinanceExportSnapshot"("userId", "createdAt");
