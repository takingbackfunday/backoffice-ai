-- Manual release DDL; requires explicit production authorization.
-- Run with psql --single-transaction and ON_ERROR_STOP, after target checks.
CREATE TYPE "public"."LedgerChangeSetState" AS ENUM ('PENDING', 'APPLIED', 'DISCARDED');

CREATE TABLE "public"."LedgerChangeSet" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "payloadVersion" INTEGER NOT NULL,
    "reviewVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "selectedCount" INTEGER NOT NULL,
    "changedCount" INTEGER NOT NULL,
    "state" "public"."LedgerChangeSetState" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgeAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,

    CONSTRAINT "LedgerChangeSet_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public"."RetiredLedgerChangeSetRequest" (
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,

    CONSTRAINT "RetiredLedgerChangeSetRequest_pkey" PRIMARY KEY ("userId", "requestId")
);

CREATE INDEX "LedgerChangeSet_userId_createdAt_idx" ON "public"."LedgerChangeSet" ("userId", "createdAt");
CREATE INDEX "LedgerChangeSet_purgeAt_id_idx" ON "public"."LedgerChangeSet" ("purgeAt", "id");
CREATE UNIQUE INDEX "LedgerChangeSet_userId_requestId_key" ON "public"."LedgerChangeSet" ("userId", "requestId");
