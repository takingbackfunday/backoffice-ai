# Bank-to-Books — P0 operational verification plan

**29 December 2026 · PLAN-3 (plan), OPS-3 and EXEC-1 (local V3 only)**

The plan itself grants no execution authority. Samuel approved the remaining local
PostgreSQL 17 V3 rehearsal as one outcome after setup. Each other item or live
target needs its own approval for the target, roles, credentials, data and scope.
Historic approvals do not carry forward.

Related: [STATUS](STATUS.md) · [ROADMAP](ROADMAP.md) · [roles and recovery](../source-statement-roles.md) ·
[evidence purge](../source-statement-evidence-purge.md) · [migrations](../migrations.md) ·
[flags](../feature-flags.md).

## Purpose

P0 operational verification is not a code increment. It produces dated, independently
reviewed evidence for the gaps recorded in STATUS:

- **V1** — first genuine authenticated CSV import.
- **V2** — first attended-worker job after cutover.
- **V3** — full role and privilege recount.
- **V4** — rollback/restore drill.
- **V5** — erasure custody, backup-window check and replay after restore.

No evidence entry is pre-filled. Run each item only under a new target-specific
approval and record results in the approved operational ticket. Update STATUS with
date, outcome and remaining limits only after independent review.

## Entry gates and evidence rules (all items)

- Before starting, record in the restricted approval ticket: item, target class
  (fresh synthetic disposable or approved live), exact target identifiers, owner or
  requester, operator, independent checker, time window, stop authority and
  rollback/recovery owner. Do not copy target identifiers into this repository.
- Confirm target identity and current flag, role and runtime booleans under fresh
  authority. Code defaults and dated rollout records are not current-state proof.
- Obtain separate approval for each transition or action: capture toggle, secret
  change, deploy/restart, worker job, purge, restore and reopening access.
- Rehearse on fresh disposable PostgreSQL 16/17 with synthetic data. Never use a
  production copy, production-derived fixture or exposed-credential target. Never use
  production `db push`.
- Use tracked migrations and the real guard runner; require literal `synced grants`.
  A successful skip is failure. A failed guard transaction does not undo earlier
  migrations.
- Never return to the retired pre-cutover worker image or old access; never restore an
  exposed credential; never use owner credentials for enabled capture; never wake the
  worker as a passive test; never set the purge-bypass mechanism manually; never
  manually delete evidence; never broaden grants to make a check pass.
- Record only approval/ticket reference, UTC date/time, duration, operator and checker
  roles, booleans, counts, neutral outcome codes and whether rollback/replay occurred.
  Never record secrets or tokens, connection details, host/project/branch/owner
  identifiers, filenames, memos, descriptions, account numbers or bank hints,
  transaction content, bank-page text, screenshots, raw traces or download URLs.
- Stop immediately on a target, identity, privilege, count or recovery-path mismatch,
  unexpected data exposure, or a step outside the approval. Preserve state, roll back
  only as approved, and report the item separately.

## V1 — First genuine authenticated CSV import

**Objective:** prove one real owner-authenticated CSV import completes signed preview,
atomic capture and ledger commit, post-commit comparison, and the return-visit path.

**Entry prerequisites:** approved owner account and non-mixed single CSV file selected
by the owner (the file and filename are not recorded in shared evidence); required
capture-role and flag booleans confirmed; fresh preview within documented limits; the
owner accepts the ledger entries committed by this genuine import.

**Safe outline:** use the normal authenticated upload and column-mapping flow; submit
once after a fresh preview; inspect the result and return-visit surfaces read-only. Do
not edit or delete records merely to tidy the evidence.

**Pass:**

- Capture-role boolean is true and the preview is valid; exactly one evidence batch is
  captured atomically with the committed ledger import.
- Row, committed, duplicate and skipped counts reconcile (counts only).
- Comparison returns an evaluated result and the result is visible on return visit.
- Raw file and filename are not retained.

**Stop/fail:** identity or target mismatch; stale preview; role-gate failure; mixed
inputs; ambiguous currency, precision or period that makes the comparison unavailable;
ledger committed without expected evidence or evidence without ledger; unexpected
duplicates; unclassified evaluator failure. An unavailable comparison is a blocked
outcome, not a pass. An evaluator failure after commit does not authorize deletion,
evidence purge or retry as a fix; stop and escalate.

## V2 — First attended-worker job after cutover

**Objective:** prove one real owner-attended worker job under the restricted
post-cutover runtime: human sign-in/2FA, export and owner review, attended artifacts
kept outside CSV capture, and a clean browser stop.

**Entry prerequisites:** separate approval from V1; owner present for human sign-in
and 2FA; intended attended-import and allow-list booleans confirmed; worker runtime
identity confirmed through the approved read-only check. Do not wake the worker as a
passive test because a boot may claim jobs.

**Safe outline:** owner starts exactly one job through the normal UI and personally
completes sign-in/2FA; follow the existing attended-import procedure only; finish with
the required browser-stop step; owner reviews the resulting import in the normal UI.

**Pass:**

- Exactly one job reaches a completed outcome; imported-row counts reconcile; attended
  artifacts remain outside source-statement CSV capture and are not mixed with a signed
  CSV capture.
- Any persisted playbook was created only after verified CSV capture and a complete
  approved route; an incomplete or unsupported route did not train a partial flow.
- Browser-stopped boolean is true; sanitized trace handling follows policy; no duplicate
  import occurs.

**Stop/fail:** runtime or target mismatch; absent human authentication; role-gate
failure; unverified capture; ambiguous export or duplicate risk; incomplete route
persisting or training a playbook; browser not stopped; any credentials, OTPs,
bank-page text or labels, transaction data, filenames or full URLs in logs or outputs.
Stop through the approved stop path only; never reuse the retired worker image or old
access.

## V3 — Full role and privilege recount

**Objective:** close the cutover gap for complete classification and effective-access
evidence.

**Entry prerequisites:** fresh disposable PostgreSQL 16/17 for the rehearsal and a
separately approved read-only target for the live recount; operator-credential custody
confirmed in the secret manager before any operator action. Report booleans and counts
only.

**Checks:**

- Every public relation and sequence classified against the baseline policy; an
  unclassified object fails the check. Inject drift in rehearsal, prove guard failure
  and rollback, then reapply and retest.
- Effective table, column, sequence and function rights for `backoffice_app` and
  `backoffice_operator`, including allowed and denied operations; `PUBLIC` and default
  privileges; membership in both directions; role attributes, ownership, settings and
  assumability; definer/invoker functions and `search_path`; all seven guards and
  triggers with expected owner and enabled state; PostgreSQL 17 `MAINTAIN` where
  applicable.
- Source tables allow app `SELECT`/`INSERT` only; no app `UPDATE`/`DELETE`/`TRUNCATE`/
  `TRIGGER`/`REFERENCES`; purge `EXECUTE` is operator-only; baseline runner reports
  literal `synced grants`.
- Confirm pooled runtime versus direct operator access separately, writer-drain and
  old-image-containment booleans, and that the attended worker uses the restricted app
  login (no dedicated worker login is claimed).

**Pass:** expected booleans on the fresh synthetic rehearsal and approved live read-only
target; any deviation stops the item. Record database version, counts and booleans.

### Local PostgreSQL 17 rehearsal

The following are technical steps within one disposable rehearsal, not separate
owner decisions. See [verification evidence](STATUS.md#verification-basis).

1. **Setup:** satisfy the [entry gates](#entry-gates-and-evidence-rules-all-items)
   in the restricted ticket. Approve one fresh disposable PostgreSQL 17 cluster,
   loopback only, explicit port, empty `_test` database, isolated from ambient
   connections and integrations. Verify identity, version, isolation and absence
   of existing app/operator roles. Agree stop and disposal procedures before
   creation. Stop on an identity or isolation mismatch.
2. **Schema:** revalidate the recorded target and emptiness. Apply existing tracked
   migrations to that verified target and check migration status. No `db push` or
   repository schema changes.
3. **Privileges and drift:** use only disposable logins, the real guard runner
   and isolated synthetic grant/DDL changes. Scope the test
   run to [grants.postgres.ts](../../src/lib/source-statements/grants.postgres.ts)
   with its [disposable fixture](../../src/lib/source-statements/fixture-postgres.ts).
   Require `synced grants` with both roles and tables present. Deliberate skip
   cases are negative controls only. Verify failure rolls back the guard transaction,
   restore the injected drift, reapply and recheck. Exclude imports and purges.
4. **Recount:** while temporary roles exist, independently compare all V3 catalog
   checks above against the [baseline](../sql/app-baseline-grants.sql) and
   [role policy](../source-statement-roles.md#verify-read-only), including effective
   `MAINTAIN` and all seven source triggers. Run read-only checks before drift and
   after recovery, before fixture teardown. Check purge permission without invoking
   the function. Verify login removal and clean shutdown. On success, revalidate
   identity before disposing of this run's cluster. Retain only permitted evidence.

Local direct connections cannot establish pooled runtime identity, writer drain,
worker access or old-image containment. A local result alone cannot pass V3 or
authorize a live recount, PostgreSQL 16 rehearsal or V4.

## V4 — Rollback/restore drill

**Objective:** prove the recovery path on an approved target before relying on it.

**Entry prerequisites:** fresh disposable target only for the first drill; any live
drill needs separate exact-target approval and steps. Confirm prior verified runtime
secrets are independently recoverable from the secret manager, neither image contains
credential-bearing scripts, and the current capture state is recorded.

**Outline:** drain writers; if capture is enabled under the approved drill, obtain
separate approval to disable it first; prefer correcting grants under approval.
Otherwise restore each affected runtime's previously verified pooled secret under
explicit approval, restart one runtime at a time and recheck prior login and reads.
Image rollback alone does not restore a secret. Retain evidence, guards and erasure
access; do not undo migrations. After an approved disable, keep capture off pending a
separate rollout decision.

**Pass:** every planned rollback/restore step restores verified prior login and reads on
the approved target; evidence, guards and erasure access remain; no credential is
exposed; writer drain is verified; outcomes are recorded as booleans and elapsed time.

**Stop/fail:** missing recovery secret or owner; guard drift; evidence loss; inability
to verify identity or reads; any proposal to reuse the retired image or old access.

## V5 — Erasure custody, backup window and replay

**Objective:** verify operator erasure access and custody, and replay after restore,
without exposing evidence.

**Entry prerequisites:** an approved erasure request and secure ticket; exact owner
verified independently; imports drained or stopped; expected owner-wide batch and line
counts confirmed independently before connecting; current backup/PITR window re-checked
at run time. Storing a restricted operator credential in the secret manager is a
separate credential change needing approval and is a precondition for the operator-role
procedure; the interim owner-connection path is an exception, not a verification pass.

**Checks:**

- Confirm operator-credential custody and effective operator-role booleans.
- Run the approved purge per the [evidence purge runbook](../source-statement-evidence-purge.md)
  and verify pre/post counts only; a fresh-session count must show `0/0`.
- For an approved restore/replay test, use the external erasure record to identify
  affected owners, keep access revoked and writers drained, replay each approved purge,
  verify `0/0`, and only then reopen access.

**Pass:** expected counts reconcile, post-purge/post-replay counts are `0/0`, no evidence
contents are read or recorded, no manual deletion or bypass occurs, and no secret is
exposed.

**Stop/fail:** custody not confirmed; role or identity mismatch; backup window unknown;
expected-count mismatch; inability to replay; any evidence content read. Do not
manually delete rows; never treat `0/0` pre-counts as a completed erasure.

## Recommended order

Start with the fresh synthetic rehearsals (V3, then V4). Then obtain separate live
approvals for V1, V2 and V5. Do not bundle approvals; a blocked or failed item does not
authorize proceeding to the next.

## Evidence record template (one per run)

| Field | Record |
|---|---|
| Verification item | V1 / V2 / V3 / V4 / V5 |
| Target class | Fresh synthetic disposable / approved live |
| Approval reference | Restricted ticket reference only |
| Operator / independent checker | Roles; checker named by role |
| Date/time and environment version | UTC timestamp; relevant app/PostgreSQL version |
| Preconditions confirmed | Approvals, custody, drain, backup window where required |
| Results | Pass/fail booleans, counts and neutral outcome codes only |
| Exceptions / stop trigger | Description without secrets or identifiers |
| Rollback or replay performed | Yes/no; resulting counts only |
| Next gate | Owner decision required / approved next step |

## Explicit boundaries

This plan authorizes no code, test, schema, migration, flag, credential, provider,
deployment or production change. It does not authorize native bank connections or
provider discovery, production data copies, or production-derived fixtures. It does not
by itself establish operational readiness or a release gate.
