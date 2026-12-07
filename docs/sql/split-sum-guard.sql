-- Database-side split Σ enforcement (PRD R6.1, SDD §3.9). Safe to reapply.
--
-- The pure core (src/lib/ledger/splits.ts) and the one transactional write
-- path (src/lib/ledger/splits-service.ts) enforce "Σ split lines = the parent
-- amount" in application code. This deferred constraint trigger is the
-- backstop: any write that leaves a transaction with split rows whose amounts
-- do not sum to Transaction.amount exactly fails at COMMIT, so multi-step
-- replacements validate on the final state, never mid-transaction.
--
-- Covered:
--   * INSERT / UPDATE / DELETE on "TransactionSplit" (checks both sides of an
--     UPDATE that moves a row between transactions);
--   * UPDATE OF "amount" on "Transaction" (the parent amount is immutable in
--     the app, but a direct write would otherwise break the invariant).
--
-- A transaction with no split rows is unconstrained (splits are optional), and
-- a DELETE of the parent row is fine (the check bails out when the parent is
-- gone). Install after the Phase 2 schema has been applied.

BEGIN;

CREATE OR REPLACE FUNCTION backoffice_check_split_sum(tx_id text) RETURNS void
LANGUAGE plpgsql VOLATILE AS $$
DECLARE parent_amount numeric; line_sum numeric;
BEGIN
  IF tx_id IS NULL THEN RETURN; END IF;
  SELECT "amount" INTO parent_amount FROM "Transaction" WHERE id = tx_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM "TransactionSplit" WHERE "transactionId" = tx_id) THEN RETURN; END IF;
  SELECT COALESCE(sum("amount"), 0) INTO line_sum FROM "TransactionSplit" WHERE "transactionId" = tx_id;
  IF line_sum IS DISTINCT FROM parent_amount THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001',
      MESSAGE = 'SPLIT_SUM_MISMATCH:' || tx_id || ':' || line_sum::text || ':' || parent_amount::text;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_transaction_split_sum_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."transactionId" IS DISTINCT FROM NEW."transactionId" THEN
    PERFORM backoffice_check_split_sum(OLD."transactionId");
  END IF;
  PERFORM backoffice_check_split_sum(CASE WHEN TG_OP = 'DELETE' THEN OLD."transactionId" ELSE NEW."transactionId" END);
  RETURN NULL; -- AFTER trigger; the return value is ignored.
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_transaction_amount_sum_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM backoffice_check_split_sum(NEW.id);
  RETURN NULL;
END;
$$;

DO $$
BEGIN
  IF to_regclass('"TransactionSplit"') IS NULL THEN RETURN; END IF;
  EXECUTE 'DROP TRIGGER IF EXISTS backoffice_transaction_split_sum ON "TransactionSplit"';
  EXECUTE 'CREATE CONSTRAINT TRIGGER backoffice_transaction_split_sum AFTER INSERT OR UPDATE OR DELETE ON "TransactionSplit" '
    || 'DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION backoffice_transaction_split_sum_guard()';
  EXECUTE 'DROP TRIGGER IF EXISTS backoffice_transaction_amount_split_sum ON "Transaction"';
  EXECUTE 'CREATE CONSTRAINT TRIGGER backoffice_transaction_amount_split_sum AFTER UPDATE OF "amount" ON "Transaction" '
    || 'DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION backoffice_transaction_amount_sum_guard()';
END;
$$;

COMMIT;
