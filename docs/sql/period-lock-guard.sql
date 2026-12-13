-- Install after the Phase 1 schema has been applied. Safe to reapply.
BEGIN;

CREATE OR REPLACE FUNCTION backoffice_period_lock_key(owner_id text) RETURNS bigint
LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT hashtextextended('backoffice:period-lock:' || owner_id, 0) $$;

CREATE OR REPLACE FUNCTION backoffice_check_period(owner_id text, day date) RETURNS void
LANGUAGE plpgsql VOLATILE AS $$
DECLARE through_day date;
BEGIN
  IF owner_id IS NULL OR day IS NULL THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock_shared(backoffice_period_lock_key(owner_id));
  IF current_setting('transaction_isolation') IN ('repeatable read', 'serializable') THEN
    -- Fail with a serialization conflict if the lock changed after this snapshot.
    PERFORM 1 FROM "PeriodLockEpoch" WHERE "userId" = owner_id FOR SHARE;
    IF NOT FOUND THEN
      INSERT INTO "PeriodLockEpoch" ("userId", version) VALUES (owner_id, 0) ON CONFLICT ("userId") DO NOTHING;
    END IF;
  END IF;
  SELECT "lockedThroughDate" INTO through_day FROM "PeriodLock" WHERE "userId" = owner_id;
  IF day <= through_day THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PERIOD_LOCKED:' || to_char(day, 'YYYY-MM-DD');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_period_lock_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."userId" <> NEW."userId" THEN
    RAISE EXCEPTION 'Period lock ownership cannot change';
  END IF;
  owner_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."userId" ELSE NEW."userId" END;
  PERFORM pg_advisory_xact_lock(backoffice_period_lock_key(owner_id));
  INSERT INTO "PeriodLockEpoch" ("userId", version) VALUES (owner_id, 1) ON CONFLICT ("userId") DO UPDATE
    SET version = "PeriodLockEpoch".version + 1;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_guard_transaction_id(tx_id text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE owner_id text; day date;
BEGIN
  SELECT a."userId", t."date"::date INTO owner_id, day FROM "Transaction" t JOIN "Account" a ON a.id = t."accountId" WHERE t.id = tx_id;
  PERFORM backoffice_check_period(owner_id, day);
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_guard_dated_value(table_name text, r jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE owner_id text; day date; source_id text;
BEGIN
  owner_id := r->>'userId';
  day := left(r->>'date', 10)::date;
  CASE table_name
    WHEN 'Transaction' THEN SELECT "userId" INTO owner_id FROM "Account" WHERE id = r->>'accountId';
    WHEN 'AllocationSet', 'TransactionSplit', 'FixedAssetSource' THEN
      PERFORM backoffice_guard_transaction_id(r->>'transactionId'); RETURN;
    WHEN 'AllocationLine' THEN
      SELECT "transactionId" INTO source_id FROM "AllocationSet" WHERE id = r->>'setId';
      PERFORM backoffice_guard_transaction_id(source_id); RETURN;
    WHEN 'MovementMatch' THEN
      PERFORM backoffice_guard_transaction_id(r->>'fromTransactionId');
      PERFORM backoffice_guard_transaction_id(r->>'toTransactionId'); RETURN;
    WHEN 'StatementPeriod' THEN day := ((r->>'period' || '-01')::date + interval '1 month - 1 day')::date;
    WHEN 'StatementLine', 'TimingItem' THEN
      SELECT "userId", (("period" || '-01')::date + interval '1 month - 1 day')::date INTO owner_id, day
        FROM "StatementPeriod" WHERE id = r->>'periodId';
    WHEN 'DebtBalance' THEN SELECT "userId" INTO owner_id FROM "Debt" WHERE id = r->>'debtId';
    WHEN 'DepreciationEntry' THEN day := ((r->>'month' || '-01')::date + interval '1 month - 1 day')::date;
    WHEN 'FixedAsset' THEN
      -- Both the placed-in-service date and any disposal date are lock-relevant.
      PERFORM backoffice_check_period(owner_id, left(r->>'placedInServiceDate', 10)::date);
      IF r->>'disposedDate' IS NOT NULL THEN
        PERFORM backoffice_check_period(owner_id, left(r->>'disposedDate', 10)::date);
      END IF;
      RETURN;
    ELSE NULL; -- An owned, directly dated row (MileageTrip: its `date` column).
  END CASE;
  PERFORM backoffice_check_period(owner_id, day);
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_guard_dated_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'Transaction' AND
     to_jsonb(OLD) - ARRAY['notes', 'tags', 'updatedAt'] = to_jsonb(NEW) - ARRAY['notes', 'tags', 'updatedAt'] THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'MileageTrip' AND
     to_jsonb(OLD) - ARRAY['notes', 'updatedAt'] = to_jsonb(NEW) - ARRAY['notes', 'updatedAt'] THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'FixedAsset' AND
     to_jsonb(OLD) - ARRAY['name', 'evidence', 'updatedAt'] = to_jsonb(NEW) - ARRAY['name', 'evidence', 'updatedAt'] THEN
    RETURN NEW;
  END IF;
  IF TG_OP <> 'INSERT' THEN PERFORM backoffice_guard_dated_value(TG_TABLE_NAME, to_jsonb(OLD)); END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  PERFORM backoffice_guard_dated_value(TG_TABLE_NAME, to_jsonb(NEW));
  RETURN NEW;
END;
$$;

-- A cascading child trigger may no longer be able to find its deleted parent.
-- Check the min affected date at the root as well, before cascading.
CREATE OR REPLACE FUNCTION backoffice_guard_dated_parent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE earliest date;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."userId" = NEW."userId" THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'Account' THEN
    SELECT min(t."date"::date) INTO earliest FROM "Transaction" t WHERE t."accountId" = OLD.id;
  ELSE
    SELECT min(b."date") INTO earliest FROM "DebtBalance" b WHERE b."debtId" = OLD.id;
  END IF;
  PERFORM backoffice_check_period(OLD."userId", earliest);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  PERFORM backoffice_check_period(NEW."userId", earliest);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS backoffice_period_lock_gate ON "PeriodLock";
CREATE TRIGGER backoffice_period_lock_gate BEFORE INSERT OR UPDATE OR DELETE ON "PeriodLock"
FOR EACH ROW EXECUTE FUNCTION backoffice_period_lock_write();

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['Transaction', 'AllocationSet', 'AllocationLine', 'MovementMatch', 'StatementPeriod', 'StatementLine',
    'TimingItem', 'SecurityDepositEvent', 'AccountBalanceAnchor', 'DebtBalance', 'BalanceItem', 'TransactionSplit', 'FixedAssetSource', 'MileageTrip', 'DepreciationEntry', 'FixedAsset', 'EscrowEntry', 'EscrowBalanceAnchor']
  LOOP
    IF to_regclass(format('%I', table_name)) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS backoffice_period_guard ON %I', table_name);
    EXECUTE format('CREATE TRIGGER backoffice_period_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION backoffice_guard_dated_row()', table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['Account', 'Debt'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS backoffice_period_guard ON %I', table_name);
    EXECUTE format('CREATE TRIGGER backoffice_period_guard BEFORE DELETE OR UPDATE OF "userId" ON %I FOR EACH ROW EXECUTE FUNCTION backoffice_guard_dated_parent()', table_name);
  END LOOP;
END;
$$;

COMMIT;
