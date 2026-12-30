# Source statement evidence purge — operator runbook

**Status:** Operator procedure for an approved action; this runbook authorizes no action. Before use, revalidate access, recovery readiness and the backup window. The [rollout record](bank-to-books/STATUS.md#recorded-rollout) and [role checks](source-statement-roles.md) are dated evidence and requirements, not proof of current access.

It applies to the code where account deletion reports the
`source statement evidence batch(es)` blocker (Option A). The 28 Dec 2026 production record lists the source-statement migration, guards, and
`backoffice_app`/`backoffice_operator` grants (14 migrations, 32 triggers). [Implemented erasure wording](../src/lib/source-statements/policy.ts):
"Deleting a transaction keeps the uploaded evidence for comparison. Approved owner erasure removes all automatic-check evidence for that
owner, including earlier versions."

## What the purge does / does not do

`public.backoffice_purge_source_statements_for_owner(p_user_id text)` is the only sanctioned delete path for captured evidence. It is
`SECURITY DEFINER`, owned by the migration/table owner, with `search_path = public, pg_temp`. In one transaction it locks the owner's
`Account` rows `FOR UPDATE`, transaction-locally enables the guard bypass GUC, deletes the owner's `SourceStatementLine` rows first, then
complete `SourceStatementBatch` chains successor-first, verifies zero batches/lines remain for that owner, and returns
`(batches_deleted, lines_deleted)`.

It is **owner-wide across all of the owner's accounts**, not single-account, and includes earlier/superseded versions. It does not delete
ledger transactions, import batches, accounts, or other owner data, and does not consult `SOURCE_STATEMENT_CHECK_ENABLED`. The function
itself is idempotent (`0/0` if called again), but it accepts **any non-empty text**: it has no built-in confirm-owner check or confirmation
token — that confirmation is the operator preflight below. Direct `DELETE`/`UPDATE`/`TRUNCATE` is refused by the guard triggers; the app
role (`backoffice_app`) has no `DELETE`/`TRUNCATE` and no purge `EXECUTE`. Do not set the bypass GUC or delete rows manually.

## When to use

- An approved owner-erasure request covering captured source evidence.
- An account deletion blocked by the `source statement evidence batch(es)` blocker, where the user is told to contact the operator (there is
  no in-app erasure route). After the purge, account deletion proceeds only if no other blockers remain.

## Access and target (state at 28 Dec 2026)

The interim path below records a dated exception, not standing permission to
use elevated access. Confirm the approved target and effective role independently
before using any example. Stop if either differs. The restricted operator variant
has different lock permissions; read [Safeguards and limits](#safeguards-and-limits)
before selecting a procedure. Do not broaden grants to make an example work.

At that date, production roles `backoffice_app` and `backoffice_operator` existed, but the operator login password was not stored in a secret manager and
operator credentials were not on Fly. The recoverable path recorded then was an authenticated Neon CLI owner connection from outside Fly
(`neondb_owner`) — never a Fly app secret, never the web/worker runtime, never `backoffice_app`. **Interim exception:** this owner
connection bypasses the restricted `backoffice_operator` `EXECUTE` boundary for the purge function, because that password is not persisted
(the owner password is recoverable via Neon CLI). Follow-up: store a `backoffice_operator` credential in the secret manager and run this
runbook via the operator role, still with the confirm-owner and expected-count preflight below.

Verify the target explicitly in the Neon console before use: project `steep-frost-95906057`, branch `br-lingering-tooth-aln5sbf3`, database
`neondb`. The Neon CLI default is **non-pooled** when `--pooled` is not passed (the command below omits it); `current_user`/
`current_database` prove identity/target only and do not distinguish pooled from non-pooled, and no SQL setting check proves pooling either.

## Procedure

1. **Confirm approval and owner, before connecting.** Record the requester identity, exact Clerk userId, scope (all evidence for that owner
   across all accounts, earlier versions included), and that the target is production. Verify the exact Clerk userId independently against
   the Clerk dashboard/requester record (four-eyes/two-person check where possible) and record it in the ticket **before** connecting; never
   substitute the ID only inside SQL. Also record **independent expected counts in the ticket before connecting** — `expected_batches`
   (`> 0`) and `expected_lines` (`>= 0`), both **owner-wide** (sum over all of the owner's accounts; e.g. evidence batch count from the
   account deletion review blocker(s) plus earlier approved read-only counts). Never copy evidence, filenames, or memo contents into the
   ticket; record counts only.
2. **Connect and run in one psql heredoc** (below). Neon CLI holds the auth; never put a connection string in history/arguments/logs (if
   `neon connection-string` is ever used for an in-memory handoff, never print or pass the URL). Replace `user_REPLACE_ME`,
   `expected_batches`, and `expected_lines` with the ticket values before running; the `0` defaults fail closed.
3. **How the script gates itself.** In one transaction it first locks the owner's `Account` rows `FOR UPDATE` (the same lock/order the purge
   function takes), then takes pre-counts under that lock, asserts pre-counts equal the ticket's expected counts with
   `expected_batches > 0` and `expected_lines >= 0` (otherwise `ROLLBACK`, no purge call — a wrong/typo owner typically yields `0/0`, which
   is **not** success), calls the purge, takes post-counts, and `COMMIT`s only if returned counts equal pre-counts **and** post-counts are
   `0/0`; otherwise `ROLLBACK`. Never `SELECT` filenames, memos, descriptions, or reference text.

   ```sh
   neon psql br-lingering-tooth-aln5sbf3 --project-id steep-frost-95906057 --role-name neondb_owner --database-name neondb <<'SQL'
   \set ON_ERROR_STOP on
   \set owner 'user_REPLACE_ME'
   \set expected_batches 0
   \set expected_lines 0
   \set ok_expected false
   \set ok_commit false
   BEGIN;
   SELECT current_user, current_database(); -- expect neondb_owner / neondb
   SELECT count(*) AS locked_accounts FROM (
     SELECT id FROM "Account" WHERE "userId" = :'owner' ORDER BY id FOR UPDATE
   ) locked;
   SELECT (SELECT count(*) FROM "SourceStatementBatch" b JOIN "Account" a ON a.id = b."accountId"
             WHERE a."userId" = :'owner') AS pre_batches,
          (SELECT count(*) FROM "SourceStatementLine" l JOIN "SourceStatementBatch" b ON b.id = l."batchId"
             JOIN "Account" a ON a.id = b."accountId" WHERE a."userId" = :'owner') AS pre_lines
   \gset
   SELECT (:pre_batches = :expected_batches AND :pre_lines = :expected_lines
             AND :expected_batches > 0 AND :expected_lines >= 0) AS ok_expected \gset
   \if :ok_expected
   SELECT batches_deleted, lines_deleted FROM public.backoffice_purge_source_statements_for_owner(:'owner') \gset
   SELECT (SELECT count(*) FROM "SourceStatementBatch" b JOIN "Account" a ON a.id = b."accountId"
             WHERE a."userId" = :'owner') AS post_batches,
          (SELECT count(*) FROM "SourceStatementLine" l JOIN "SourceStatementBatch" b ON b.id = l."batchId"
             JOIN "Account" a ON a.id = b."accountId" WHERE a."userId" = :'owner') AS post_lines
   \gset
   SELECT (:batches_deleted = :pre_batches AND :lines_deleted = :pre_lines
             AND :post_batches = 0 AND :post_lines = 0) AS ok_commit \gset
   \if :ok_commit
   COMMIT;
   \echo COMMITTED counts-only verified
   \else
   ROLLBACK;
   \echo ROLLED BACK - check failed - STOP and escalate
   \endif
   \else
   ROLLBACK;
   \echo ROLLED BACK - expected counts mismatch or unset - STOP and escalate
   \endif
   SQL
   ```

4. **Verify and record.** After a commit, re-run the count-only queries in a **fresh session** and confirm they show `0/0`; record counts,
   timestamp, and operator in the ticket (counts only, never evidence contents). If any check failed, the script rolled back, or psql
   stopped on error (the uncommitted transaction rolls back): escalate, do not manually delete rows, and do not treat `0/0` pre-counts as a
   completed erasure.
5. **Retry account deletion** (if requested). If the account had only the evidence blocker, it can now be deleted — subject to any other
   blockers. Note that evidence on the owner's other accounts is also gone.

## Safeguards and limits

- Concurrent capture blocks on the owner's `Account FOR UPDATE` lock until the purge commits. New capture can re-add evidence after the purge
  if the user imports again (while the account still exists): the function does not stop new captures, so purge only after the
  deletion/erasure request and after imports are drained or stopped.
- A live-database purge does not erase earlier backups or PITR points. Check the production Neon PITR window in the console (6 hours recorded
  2026-12-12 in `docs/c2-release-review.md`; re-check before use). If a restore to before a completed purge happens, keep access revoked and
  replay the purge for every erased owner recorded outside the database before reopening access.
- If this runbook is later run as `backoffice_operator` (follow-up above), omit the explicit `Account ... FOR UPDATE` statement: the
  operator role has only `SELECT (id, "userId")` on `Account`; the purge function's internal owner-rights lock still serializes concurrent
  capture, and the returned-vs-pre-count gate rolls back safely if a capture lands first.
- Operator-only: no in-app erasure route exists and no new Fly secret is needed for the interim owner path.
