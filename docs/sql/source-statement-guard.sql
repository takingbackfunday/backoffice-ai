-- Source statement storage safeguards (Increment 2 F1). Safe to reapply.
-- Install after migration 20261228000100_source_statement_storage.
--
-- Rows in "SourceStatementBatch" / "SourceStatementLine" are evidence facts:
-- once captured they cannot be edited or deleted by normal application
-- writes. This guard installs:
--   * BEFORE INSERT validation of counts, declared-fact flags, period order
--     and completeness accounting (COMPLETE requires every outcome count
--     known, zero disqualifying outcomes, and counts summing to inputCount);
--     a source line's ledger link must exist on the same account at insert
--     time (the link is a plain ID, not an FK, so later ledger deletion of
--     that transaction stays allowed and shows as a statement-only row);
--   * a deferred supersession-cycle check (the unique predecessor index
--     already forbids forks; this catches cycles built by one multi-row
--     INSERT, whose FK checks only run at statement end);
--   * immutability triggers blocking UPDATE (always) and DELETE/TRUNCATE
--     (unless the operator purge is running);
--   * backoffice_purge_source_statements_for_owner(text): the SINGLE
--     restricted operator purge path. It sets a transaction-local GUC that
--     only this function sets, locks the owner's Account rows FOR UPDATE
--     (closing the concurrent-insert race against the batch FK), deletes
--     the owner's lines first, then the owner's complete batch chains
--     (including superseded batches), and verifies zero source rows remain
--     for that owner. Other owners are untouched. EXECUTE is revoked from
--     PUBLIC below; DELETE/TRUNCATE are likewise revoked from PUBLIC.
--
-- TRUST BOUNDARY (honest scope): the GUC + SECURITY DEFINER purge function
-- protects against ACCIDENTAL application/ORM writes — the triggers make
-- everyday updates/deletes fail loudly. It is NOT a privilege boundary
-- against a hostile or compromised writer holding the table-owner role
-- (which is how the Neon app connects today): such a role can set the GUC
-- itself, drop triggers, or re-grant rights. True privilege separation
-- requires deploying the app under a NON-OWNER role with no DELETE/TRUNCATE
-- grant on these tables and EXECUTE on the purge function granted only to
-- the operator role. That role split is a pre-F2 / production deployment
-- gate and MUST be in place before capture is enabled. All guard functions
-- pin SET search_path = public, pg_temp. The PUBLIC revokes here are
-- defense in depth for other roles only. Application code must never set
-- the purge GUC directly.
--
-- Retention/erasure policy (documented, enforced by process): records are
-- retained while the bank account is active; no filename or raw file is
-- ever stored; approved owner erasure runs this purge; backups expire on
-- the provider cycle and are never rewritten.

BEGIN;
SET LOCAL search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION backoffice_source_statement_purge_active() RETURNS boolean
LANGUAGE sql VOLATILE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(current_setting('backoffice.source_statement_purge', true), '') = 'on'
$$;

CREATE OR REPLACE FUNCTION backoffice_source_statement_batch_validate() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  cnt text;
  val int;
BEGIN
  IF NEW."fileCount" < 1 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_FILE_COUNT:' || NEW.id;
  END IF;
  IF NEW."fileIndex" < 0 OR NEW."fileIndex" >= NEW."fileCount" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_FILE_INDEX:' || NEW.id;
  END IF;
  IF NEW."inputCount" < 0 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_INPUT_COUNT:' || NEW.id;
  END IF;
  IF btrim(NEW.currency) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_CURRENCY:' || NEW.id;
  END IF;
  IF NEW."declaredPeriodStart" IS NOT NULL AND NEW."declaredPeriodEnd" IS NOT NULL
     AND NEW."declaredPeriodEnd" < NEW."declaredPeriodStart" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_DECLARED_PERIOD:' || NEW.id;
  END IF;
  IF NEW."supersedesBatchId" IS NOT NULL AND NEW."supersedesBatchId" = NEW.id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_SUPERSESSION_SELF:' || NEW.id;
  END IF;
  -- Declared-fact presence flags must agree with value presence; absent is
  -- not zero, so a stray flag or value is rejected rather than guessed.
  IF NEW."hasDeclaredOpeningBalance" <> (NEW."declaredOpeningBalance" IS NOT NULL)
     OR NEW."hasDeclaredClosingBalance" <> (NEW."declaredClosingBalance" IS NOT NULL)
     OR NEW."hasDeclaredCredits" <> (NEW."declaredCredits" IS NOT NULL)
     OR NEW."hasDeclaredDebits" <> (NEW."declaredDebits" IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_DECLARED_FLAG:' || NEW.id;
  END IF;
  FOREACH cnt IN ARRAY ARRAY['insertedCount','matchedExistingCount','sourceOnlyCount','excludedCount','lockedCount','unreadableCount','rejectedCount','ambiguousCount'] LOOP
    val := (to_jsonb(NEW) ->> cnt)::int;
    IF val IS NOT NULL AND val < 0 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_COUNT_NEGATIVE:' || NEW.id || ':' || cnt;
    END IF;
  END LOOP;
  -- COMPLETE means: server-verified extraction, every outcome count known
  -- (unknown is null, never zero), none of the disqualifying outcomes, and
  -- all counts accounting for inputCount. An EMPTY statement can never be
  -- complete (inputCount must be > 0; SDD §6, matching deriveCompleteness
  -- in src/lib/source-statements/policy.ts). Anything else cannot pass;
  -- that is an application-level Basis-unavailable state, not a DB guess.
  IF NEW.completeness::text = 'COMPLETE' THEN
    IF NEW."inputCount" <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_COMPLETE_EMPTY_INPUT:' || NEW.id;
    END IF;
    IF NEW."insertedCount" IS NULL OR NEW."matchedExistingCount" IS NULL
       OR NEW."sourceOnlyCount" IS NULL OR NEW."excludedCount" IS NULL
       OR NEW."lockedCount" IS NULL OR NEW."unreadableCount" IS NULL
       OR NEW."rejectedCount" IS NULL OR NEW."ambiguousCount" IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_COMPLETE_UNKNOWN_COUNT:' || NEW.id;
    END IF;
    IF NEW."excludedCount" <> 0 OR NEW."lockedCount" <> 0 OR NEW."unreadableCount" <> 0
       OR NEW."rejectedCount" <> 0 OR NEW."ambiguousCount" <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_COMPLETE_DISQUALIFIED:' || NEW.id;
    END IF;
  END IF;
  IF NEW."insertedCount" IS NOT NULL AND NEW."matchedExistingCount" IS NOT NULL
     AND NEW."sourceOnlyCount" IS NOT NULL AND NEW."excludedCount" IS NOT NULL
     AND NEW."lockedCount" IS NOT NULL AND NEW."unreadableCount" IS NOT NULL
     AND NEW."rejectedCount" IS NOT NULL AND NEW."ambiguousCount" IS NOT NULL
     AND NEW."insertedCount" + NEW."matchedExistingCount" + NEW."sourceOnlyCount"
       + NEW."excludedCount" + NEW."lockedCount" + NEW."unreadableCount"
       + NEW."rejectedCount" + NEW."ambiguousCount" <> NEW."inputCount" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_COUNT_SUM:' || NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_source_statement_line_validate() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE batch_currency text;
BEGIN
  IF NEW."sourceOrdinal" < 0 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_LINE_ORDINAL:' || NEW.id;
  END IF;
  IF NEW."occurrence" < 0 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_LINE_OCCURRENCE:' || NEW.id;
  END IF;
  SELECT currency INTO batch_currency FROM "SourceStatementBatch"
   WHERE "accountId" = NEW."accountId" AND id = NEW."batchId";
  IF FOUND AND NEW.currency <> batch_currency THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_LINE_CURRENCY:' || NEW.id;
  END IF;
  -- Insert-time link check only. No FK: the linked transaction may later be
  -- deleted, leaving this evidence row to report as statement-only.
  IF NEW."transactionId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "Transaction" WHERE id = NEW."transactionId" AND "accountId" = NEW."accountId"
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'SOURCE_STATEMENT_TRANSACTION_ACCOUNT_MISMATCH:' || NEW.id || ':' || NEW."transactionId";
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_source_statement_supersession_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  visited text[] := ARRAY[NEW.id];
  cur text := NEW."supersedesBatchId";
  next_id text;
  steps int := 0;
BEGIN
  WHILE cur IS NOT NULL LOOP
    steps := steps + 1;
    IF steps > 10000 OR cur = ANY (visited) THEN
      RAISE EXCEPTION USING ERRCODE = '23514',
        MESSAGE = 'SOURCE_STATEMENT_SUPERSESSION_CYCLE:' || NEW.id;
    END IF;
    visited := visited || cur;
    SELECT "supersedesBatchId" INTO next_id FROM "SourceStatementBatch"
     WHERE "accountId" = NEW."accountId" AND id = cur;
    IF NOT FOUND THEN EXIT; END IF;
    cur := next_id;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_source_statement_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
      MESSAGE = 'SOURCE_STATEMENT_IMMUTABLE:' || TG_TABLE_NAME::text || ':' || OLD.id;
  END IF;
  IF backoffice_source_statement_purge_active() THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION USING ERRCODE = '42501',
    MESSAGE = 'SOURCE_STATEMENT_IMMUTABLE:' || TG_TABLE_NAME::text || ':' || OLD.id;
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_source_statement_truncate_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF backoffice_source_statement_purge_active() THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION USING ERRCODE = '42501',
    MESSAGE = 'SOURCE_STATEMENT_IMMUTABLE:' || TG_TABLE_NAME::text || ':TRUNCATE';
END;
$$;

CREATE OR REPLACE FUNCTION backoffice_purge_source_statements_for_owner(p_user_id text)
RETURNS TABLE (batches_deleted bigint, lines_deleted bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  deleted_count bigint;
  remaining_batches bigint;
  remaining_lines bigint;
BEGIN
  IF p_user_id IS NULL OR btrim(p_user_id) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SOURCE_STATEMENT_PURGE_OWNER_REQUIRED';
  END IF;
  batches_deleted := 0;
  lines_deleted := 0;
  -- Lock every Account row of this owner FOR UPDATE for this transaction
  -- (deterministic id order). A concurrent capture INSERT into these
  -- tables takes FOR KEY SHARE on the parent Account row via its FK, so
  -- it blocks until the purge commits — closing the race where a row is
  -- inserted after the purge's deletes/verify but before commit.
  PERFORM 1 FROM "Account" WHERE "userId" = p_user_id ORDER BY id FOR UPDATE;
  PERFORM set_config('backoffice.source_statement_purge', 'on', true);

  DELETE FROM "SourceStatementLine" l
   USING "SourceStatementBatch" b, "Account" a
   WHERE b.id = l."batchId" AND a.id = b."accountId" AND a."userId" = p_user_id;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  lines_deleted := deleted_count;

  -- Delete chains successor-first: each pass removes batches that no
  -- remaining batch supersedes, inside this same transaction.
  LOOP
    DELETE FROM "SourceStatementBatch" b
     USING "Account" a
     WHERE a.id = b."accountId" AND a."userId" = p_user_id
       AND NOT EXISTS (
         SELECT 1 FROM "SourceStatementBatch" s
          WHERE s."accountId" = b."accountId" AND s."supersedesBatchId" = b.id
       );
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    batches_deleted := batches_deleted + deleted_count;
    EXIT WHEN deleted_count = 0;
  END LOOP;

  SELECT count(*) INTO remaining_batches
    FROM "SourceStatementBatch" b JOIN "Account" a ON a.id = b."accountId"
   WHERE a."userId" = p_user_id;
  SELECT count(*) INTO remaining_lines
    FROM "SourceStatementLine" l
    JOIN "SourceStatementBatch" b ON b.id = l."batchId"
    JOIN "Account" a ON a.id = b."accountId"
   WHERE a."userId" = p_user_id;
  IF remaining_batches <> 0 OR remaining_lines <> 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001',
      MESSAGE = 'SOURCE_STATEMENT_PURGE_INCOMPLETE:' || p_user_id
        || ':' || remaining_batches::text || ':' || remaining_lines::text;
  END IF;

  PERFORM set_config('backoffice.source_statement_purge', 'off', true);
  RETURN QUERY SELECT batches_deleted, lines_deleted;
  RETURN;
END;
$$;

REVOKE ALL ON FUNCTION backoffice_purge_source_statements_for_owner(text) FROM PUBLIC;

DO $$
BEGIN
  IF to_regclass('"SourceStatementBatch"') IS NOT NULL
     AND to_regclass('"SourceStatementLine"') IS NOT NULL THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON TABLE "SourceStatementBatch", "SourceStatementLine" FROM PUBLIC';
  END IF;
  IF to_regclass('"SourceStatementBatch"') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS backoffice_source_statement_batch_insert_guard ON "SourceStatementBatch"';
    EXECUTE 'CREATE TRIGGER backoffice_source_statement_batch_insert_guard BEFORE INSERT ON "SourceStatementBatch" '
      || 'FOR EACH ROW EXECUTE FUNCTION backoffice_source_statement_batch_validate()';
    EXECUTE 'DROP TRIGGER IF EXISTS backoffice_source_statement_supersession_cycle ON "SourceStatementBatch"';
    EXECUTE 'CREATE CONSTRAINT TRIGGER backoffice_source_statement_supersession_cycle AFTER INSERT ON "SourceStatementBatch" '
      || 'DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION backoffice_source_statement_supersession_check()';
    EXECUTE 'DROP TRIGGER IF EXISTS backoffice_source_statement_immutable ON "SourceStatementBatch"';
    EXECUTE 'CREATE TRIGGER backoffice_source_statement_immutable BEFORE UPDATE OR DELETE ON "SourceStatementBatch" '
      || 'FOR EACH ROW EXECUTE FUNCTION backoffice_source_statement_immutable()';
    EXECUTE 'DROP TRIGGER IF EXISTS backoffice_source_statement_truncate_guard ON "SourceStatementBatch"';
    EXECUTE 'CREATE TRIGGER backoffice_source_statement_truncate_guard BEFORE TRUNCATE ON "SourceStatementBatch" '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION backoffice_source_statement_truncate_guard()';
  END IF;
  IF to_regclass('"SourceStatementLine"') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS backoffice_source_statement_line_insert_guard ON "SourceStatementLine"';
    EXECUTE 'CREATE TRIGGER backoffice_source_statement_line_insert_guard BEFORE INSERT ON "SourceStatementLine" '
      || 'FOR EACH ROW EXECUTE FUNCTION backoffice_source_statement_line_validate()';
    EXECUTE 'DROP TRIGGER IF EXISTS backoffice_source_statement_immutable ON "SourceStatementLine"';
    EXECUTE 'CREATE TRIGGER backoffice_source_statement_immutable BEFORE UPDATE OR DELETE ON "SourceStatementLine" '
      || 'FOR EACH ROW EXECUTE FUNCTION backoffice_source_statement_immutable()';
    EXECUTE 'DROP TRIGGER IF EXISTS backoffice_source_statement_truncate_guard ON "SourceStatementLine"';
    EXECUTE 'CREATE TRIGGER backoffice_source_statement_truncate_guard BEFORE TRUNCATE ON "SourceStatementLine" '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION backoffice_source_statement_truncate_guard()';
  END IF;
END;
$$;

COMMIT;
