-- Additive deployment prerequisite. Do not run as part of local verification.
-- Same idempotent pattern as tax-close-review-progress.sql. Run from the Fly
-- machine with the app's own DIRECT_URL before enabling the flag.
DO $$ BEGIN
  CREATE TYPE "PropertyChangeIntentState" AS ENUM ('PENDING', 'APPLIED', 'DISCARDED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE TABLE IF NOT EXISTS "PropertyChangeIntent" (
  "id" UUID NOT NULL,
  "userId" TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "payloadVersion" INTEGER NOT NULL,
  "reviewVersion" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "state" "PropertyChangeIntentState" NOT NULL DEFAULT 'PENDING',
  "approvalChannel" TEXT,
  "elicitationClientName" TEXT,
  "elicitationClientVersion" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "purgeAt" TIMESTAMP(3) NOT NULL,
  "resolvedAt" TIMESTAMP(3),
  "resolvedByUserId" TEXT,
  CONSTRAINT "PropertyChangeIntent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PropertyChangeIntent_userId_createdAt_idx" ON "PropertyChangeIntent"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "PropertyChangeIntent_purgeAt_id_idx" ON "PropertyChangeIntent"("purgeAt", "id");
CREATE INDEX IF NOT EXISTS "PropertyChangeIntent_transactionId_idx" ON "PropertyChangeIntent"("transactionId");
