-- REVIEW ONLY: interim expansion for the isolated Phase 1 replay release.
-- Apply only after explicit authorization and target/schema confirmation.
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
