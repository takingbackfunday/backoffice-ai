-- Phase 1 production migration, step 1: enum + nullable Project.accountingRole.
-- Applied to production on 2026-12-05, before docs/sql/phase-one-prod-expand.sql
-- (which backfills NULLs and enforces NOT NULL). Kept for migration history;
-- fresh environments build the schema with `prisma db push` instead.
-- Use a verified direct connection and a client that stops on the first error.
-- Intentionally non-idempotent: unexpected schema state must stop the rollout.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE TYPE public."WorkspaceAccountingRole" AS ENUM (
  'STANDARD', 'SHARED_OVERHEAD', 'PERSONAL', 'UNATTRIBUTED'
);
ALTER TABLE public."Project"
  ADD COLUMN "accountingRole" public."WorkspaceAccountingRole";

COMMIT;
