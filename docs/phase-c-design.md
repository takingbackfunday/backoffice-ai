# Phase C design: owner-attested statement periods & payee merge

**Status:** Design decisions approved by the owner on 2026-12-12 (all 8 below). Local build committed `55644a5`; **Gate 3 executed 2026-12-12** (DDL applied to prod, code deployed dark, then `MCP_STATEMENT_ATTESTATION_ENABLED=1` flipped on the owner's explicit word — see the execution record at the end).

Sources: [PRD](specs/prd-mcp-first-tax-experience.md) (§3 Track M2/M4, §7 open question #1) and [SDD](specs/sdd-mcp-first-tax-experience.md) (§2.2, §2.3, §3.5B, §3.9, §7 Gate 3). Where this doc differs from the SDD, this doc wins — the differences are the approved decisions in the table below.

## The idea in plain terms

Each account-month in a tax close is a page in a binder.

- **Bank-checked (`RECONCILED`)** — the page was checked line-by-line against an uploaded bank statement.
- **Owner-stamped (`OWNER_ATTESTED`, new)** — the owner vouched for the page instead: the month was empty, the account was closed, or the start/end balances were read off a statement and the math ties out exactly.

The two stamps are never mixed up. Every count, preview, workflow response, export, and the CPA workbook shows bank-checked and owner-stamped months **side by side**, so the CPA always sees which is which.

Phase C also adds **payee merge**: combining duplicate payee names (e.g. "HOME DEPOT #123" and "Home Depot") into one, safely moving transactions and rules first.

## Decisions approved 2026-12-12

| # | Decision | Approved choice |
|---|---|---|
| 1 | Extra checkbox at final sign-off when owner-stamped months exist? | **Yes.** A warning box lists the stamped months, and a second required checkbox must be ticked before approval. With zero stamped months, the screen is unchanged (see §Final sign-off). |
| 2 | A late import lands in an already-stamped month — what happens? | **Live re-check at final sign-off only.** The stamp stays in place, but the final check re-verifies the math against current ledger data and blocks sign-off if it no longer ties. No automatic un-stamping inside the import path. |
| 3 | Declared balances don't tie to the ledger (off by ≥1¢)? | **Save the attempt as `MISMATCHED`** with the declared balances and note stored, and return the exact difference in cents. (Amends the SDD §2.2 comment "kind non-null only when OWNER_ATTESTED" — see §Data model.) |
| 4 | Who may be (re-)stamped? | Any of `UNVERIFIED` / `NEEDS_REVIEW` / `MISMATCHED` / `OWNER_ATTESTED`. **Never** overwrite a bank-checked (`RECONCILED`) month, and never stamp inside a finalized close (§3.5B of the SDD was silent on re-stamping and finalized closes; this fills that gap). |
| 5 | Bulk-stamping empty months: one shared note for the whole batch? | **Yes.** One note text is copied to each period in the batch. Periods that already have bank statement lines on file are skipped, in addition to the SDD's activity/status skips. |
| 6 | How is a payee merge approved? | **Chat-confirmed direct write.** The owner sees the exact preview in chat (counts, date range, blockers) and confirms the exact scope before anything is applied — the same pattern as `update_tax_close` / `create_vendor`. No browser review screen for merges in Phase C; the preview fingerprint, idempotency key, and receipt protect the write. This closes the SDD §3.9 "MCP_DIRECT_APPROVAL_ENABLED=1 (or browser)" hole, where no browser merge UI existed. |
| 7 | Does the merge receipt save the old payee names? | **Yes.** Names are snapshotted alongside IDs, so the audit trail stays readable after the source payees are deleted. |
| 8 | Web-app buttons for stamping months in Phase C? | **No.** Stamping is MCP-only in Phase C. `attestedVia` still allows `'APP'` so a future app UI needs no schema change. (The final sign-off checkbox in decision 1 *is* app UI and *is* in Phase C — it is a confirmation, not a stamping tool.) |

## Data model (queued DDL — Gate 3, not yet approved)

All additive; no existing rows change meaning [SDD §2.2/§2.3](specs/sdd-mcp-first-tax-experience.md#2-data-model-additive-ddl-only):

- `ALTER TYPE "StatementPeriodStatus" ADD VALUE 'OWNER_ATTESTED'` — additive enum value. Postgres cannot always add an enum value inside a transaction that also uses it; verify the exact mechanism on a throwaway Postgres before any prod DDL.
- New enum `StatementAttestationKind`: `ZERO_ACTIVITY | CLOSED_ACCOUNT | BALANCE_DECLARED`.
- Four nullable columns on `StatementPeriod`: `attestationKind`, `attestationNote` (max 500 chars), `attestedAt`, `attestedVia` (`'MCP' | 'APP'`).
  - **Amended invariant (decision 3):** attestation fields may also be present on a `MISMATCHED` row left by a failed balance attempt. Only `OWNER_ATTESTED` counts as attested; `attestedAt` is set only on a successful stamp.
- New table `PayeeMergeReceipt` per SDD §2.3, **plus** name snapshots per decision 7: `targetPayeeName`, `sourcePayeeNames[]` (parallel to the stored IDs). `userId` is a plain Clerk string with no FK (schema-wide pattern), so receipts must be added to the owner-erasure sweep; the row intentionally survives later payee deletion as history.

## Owner-stamped months

### `attest_statement_period` (MCP, `finance:write`, behind `MCP_TAX_CLOSE_ENABLED=1` + `MCP_STATEMENT_ATTESTATION_ENABLED=1`)

Inputs: `periodId`, `kind`, optional `openingBalanceCents` / `closingBalanceCents` (required for `BALANCE_DECLARED`), `note` (3–500 chars, the owner's stated source).

- `ZERO_ACTIVITY` / `CLOSED_ACCOUNT`: **refuse (409)** if the month has any in-scope ledger rows, or already has bank statement lines (reconcile those instead). Only genuinely empty months qualify.
- `BALANCE_DECLARED`: compute `ledgerNetCents` from the ledger (same half-open month range the reconcile path uses) and `expectedClosing = opening + ledgerNet`.
  - Exact tie → `OWNER_ATTESTED`, storing balances, `statementActivity = ledgerNetCents`, kind, note, `attestedAt`, `attestedVia = 'MCP'`.
  - Off by ≥1¢ → `MISMATCHED` with the declared balances/kind/note stored (decision 3), returning the exact `differenceCents`. Never silently pass a break.
- **Never overwrite `RECONCILED`** (409 `ALREADY_RECONCILED`); allowed starting states per decision 4; refuse on a finalized close.
- **Period lock:** call `assertDatesUnlocked()` first for a clean 409; the Postgres guard (`docs/sql/period-lock-guard.sql`) already covers `StatementPeriod` and rejects a write ending on/before the lock date automatically.
- **Reconcile trap:** `reconcileStatementPeriod` currently overwrites status from its re-derived result. Calling it on an owner-stamped month (no statement lines) would silently erase the stamp back to unverified. Phase C must guard it to refuse/skip `OWNER_ATTESTED` periods.

### `bulk_attest_zero_activity_periods` (MCP, `finance:write`, same flags)

- Only `ZERO_ACTIVITY` / `CLOSED_ACCOUNT`; only `UNVERIFIED` periods with 0 ledger rows; max 50 accounts; **one transaction** (all-or-nothing for the attested set).
- One shared note copied to every attested period (decision 5).
- Periods that already have statement lines are skipped too (decision 5) — a month with an uploaded statement should be bank-checked, not owner-stamped.
- Returns `{ attestedCount, skippedWithActivityCount, skippedNonUnverifiedCount, skippedWithStatementLinesCount }`.

### Readiness, disclosure, and the final-review bypass (the load-bearing change)

Today a period counts as ready for final sign-off only if it is `RECONCILED` with `sourceEvidence` **and** re-deriving from its stored statement lines still says reconciled. Owner-stamped months have no lines, so they would block forever. Phase C changes:

- `OWNER_ATTESTED` counts as **covered but disclosed** everywhere the "312 statements" wall appears: `assessTaxClose` statement targets, `deriveLiveReview`, `get_close_status.counts.owner_attested`, and `get_tax_close_workflow.readiness.ownerAttestedPeriods` (with `unreconciledPeriods` excluding attested months). MCP output schemas gain the additive `ownerAttestedPeriods` field. Counts are always shown side by side: bank-checked vs owner-stamped vs `unverified + needs_review + mismatched`.
- **Final-review bypass:** an owner-stamped period counts ready iff kind + note + `attestedAt` are present, the currency still matches the account, and the kind-specific tie still holds **live** (decision 2): zero/closed months still have no ledger rows; balance-declared months still satisfy `stored opening + current ledgerNet === stored closing`. Such periods skip both the `sourceEvidence` requirement and the `reconcilePeriod` re-derivation. A missing period row still counts unready. A stamp whose tie later breaks (e.g. a late import) counts unready until re-stamped or reconciled — no background write demotes it.
- Draft freeze (`freezeTaxClose`) is unaffected; it already persists despite blockers.
- **Snapshot/hash:** attestation fields (kind, note, `attestedAt`, balances) must join the `statementsHash` field selection, or differing notes would hash identically. The frozen snapshot embeds `reconciledCount` vs `ownerAttestedCount`, computed identically in preview and approve.
- **Workbook:** the Reconciliation tab picks up the new status free once the mapping exists. Summary-tab attested rows are added **only when the attested count is > 0**, so frozen snapshots with none stay byte-identical (an existing test pins an exact workbook byte hash for an old snapshot).

### Final sign-off screen (decision 1)

`previewFinalTaxClose` additionally returns `reconciledCount` + `ownerAttestedCount`. On the report screen:

- The counts line shows three numbers (bank-checked · owner-stamped · remaining).
- If `ownerAttestedCount > 0`: an amber disclosure box above the checkboxes ("Y months rely on your word instead of a bank statement… your CPA will see which"), with a collapsible per-account list (account names must be added to the payload) grouped by account, showing kind in plain words + note; and a **second, unticked checkbox**: "I confirm these owner-stamped months are accurate for my preparer." Approve stays disabled until **both** boxes are ticked. If the count is 0, box and checkbox are absent and the old flow is unchanged. A freshly loaded preview resets both new checkboxes, like the existing confirm/lock-through resets.
- **Server is the guard, not the UI:** the approve route gains optional `acknowledgeOwnerAttestedPeriods` (literal `true`); `approveFinalTaxClose` **rejects (409) if the attested count is > 0 and the flag is not true**.
- The tick itself is **not** part of the hashed preview payload — the hash binds *what was reviewed*; the tick is an enforcement gate. Including it would make preview and approve hashes never match.

## Payee merge

### `preview_payee_merge` (read-only, `finance:read`)

Ownership of target + 1–10 distinct sources; per-source transaction counts and earliest/latest dates; `lockedCount` + earliest locked date; vendor-link conflicts; rule/suggestion counts. Returns a deterministic `previewHash` over sorted source IDs, target ID, transaction count, vendor links, and rule counts.

### `apply_payee_merge` (write, `finance:write`, decision 6)

1. Inside a `RepeatableRead` transaction, **first** look up `PayeeMergeReceipt` by `(userId, idempotencyKey)`. Same `previewHash` → return the stored receipt unchanged (this must precede payee-ownership validation, because the sources are already deleted on a replay). Different hash → 409.
2. Otherwise recompute the preview; stale hash → 409 `STALE_PREVIEW`; any locked-period rows → 409 `PERIOD_LOCKED` (with count + earliest date); conflicting vendor links → 409 `VENDOR_CONFLICT`.
3. Re-point **all three** relations — `Transaction.payeeId`, `CategorizationRule.payeeId`, `RuleSuggestion.payeeId`. All three are optional with Prisma's default `SetNull` on payee delete, so omitting any one silently detaches live rules/suggestions. Transaction updates are likewise covered by the period-lock guard trigger.
4. Inherit `vendorId` / `defaultCategoryId` onto the target only if the target's is null and the sources agree. **Disagreement blocks only for vendor** (1099 money); category-default disagreement just means "don't inherit", not a block.
5. Delete the source payees and insert the receipt (including name snapshots, decision 7) **in the same transaction** — merge and audit record commit or roll back together.

## Implementation checklist (for the Gate 3 build)

- `src/lib/tax-close/service.ts`: TS status union + `STATUS_TO_DB`/`STATUS_FROM_DB` maps + counts initializer gain `owner_attested` (the exhaustive `Record` over the DB enum fails compilation until mapped — a useful tripwire). Guard `reconcileStatementPeriod` against `OWNER_ATTESTED` rows (see trap above).
- `src/lib/tax-close/report.ts` + `review-live.ts`: covered-but-disclosed treatment, final-review bypass, snapshot/hash fields, workbook summary rows only when attested count > 0.
- `src/app/api/finance/tax-close/[closeId]/approve/route.ts` + report screen components: second checkbox, disclosure box, server-side 409 guard. Keep components under the 400-line cap.
- `src/lib/mcp/output-schemas.ts` + `finance-tools.ts`: additive `ownerAttestedPeriods`; tool descriptions that enumerate statuses must list the new one. Run `pnpm validate:sql` if any raw SQL is added.
- `docs/mcp-product-parity.md`: add the two attestation tools + merge tools (parity completeness is asserted by tests).
- Tests per SDD §6: zero-activity refusal with ledger rows; $0.01-off balance lands `MISMATCHED` with exact delta; locked period 409; already-reconciled 409; live re-check breaks a stamp after a late import; merge re-point/replay/conflict cases; old snapshot with zero attested months stays byte-identical.

## Rollout (Gate 3)

1. Owner explicitly approves the Phase C DDL (enum value, attestation columns, `StatementAttestationKind`, `PayeeMergeReceipt`).
2. Verify the enum-add mechanism and `docs/sql/period-lock-guard.sql` against a throwaway Postgres first. *(Local prep done 2026-12-12 on PostgreSQL 17: `ALTER TYPE … ADD VALUE` inside a transaction commits harmlessly, but the new value cannot be *used* until that transaction commits ("unsafe use of new value … New enum values must be committed before they can be used"). So at Gate 3 the enum add must run as its own committed statement **before** any other DDL/data transaction that touches the new value.)*
3. Apply DDL (`pnpm db:push`), deploy with `MCP_STATEMENT_ATTESTATION_ENABLED=0`, and test on a synthetic account.
4. Flip the flag only on the owner's separate explicit authorization; verify the new tools are absent before and present after, with a read-only smoke check (no prod write as a smoke test).

**Gate 3 execution record (2026-12-12):**
- Pre-flight (read-only): prod enum had exactly the 4 old values; no attestation columns/type/receipt table existed; `backoffice_period_guard` trigger + guard function present on `StatementPeriod` (312 period rows).
- Enum-add `AFTER 'RECONCILED'` syntax verified on throwaway PostgreSQL 17 first, then applied to prod as its own committed statement; `StatementAttestationKind` type, the 4 nullable `StatementPeriod` columns, and the `PayeeMergeReceipt` table + indexes followed as separate committed statements. `pnpm prisma db push` afterwards reported **already in sync** (no-op); existing rows untouched.
- `MCP_STATEMENT_ATTESTATION_ENABLED=0` set explicitly in prod secrets (dark). Code pushed (`55644a5`): CI run 48959287979 success (includes the new Phase C disposable-Postgres step), Deploy run 48959287901 success.
- Read-only smoke via MCP on the live TY2025 close: 312 periods, `owner_attested: 0`, app healthy. Attestation tools absent while the flag is 0 (registration is flag-gated; unit-tested).
- **Flag flip (2026-12-12, owner said "flip"):** `MCP_STATEMENT_ATTESTATION_ENABLED=1` set in prod secrets and deployed (secret digest matches the other `=1` flags; Fly machine started with health checks passing). Registration gating is unit/CI-proven (absent at 0, present at 1), but the long-lived OpenCode session that executed the flip held a pre-deploy tool catalog, so in-session verification requires an MCP reconnect on the client side; no prod write was used as a smoke test. First real stamps are owner-directed (note approved per month in chat).
- **First real use (2026-12-12, owner said "proceed"):** after reconnect verification (all 4 Phase C tools present; merge preview read-only probe OK), one bulk `ZERO_ACTIVITY` stamp of the 3 zero-activity accounts in TY2025 (Amex X62002, CapOne Savings X2519, InTouch Checking — 36 periods, note "No activity in 2025", 0 skipped). Counts after: `owner_attested: 36`, `unverified: 276`. The owner then paused further stamping (infrastructure only); the remaining 276 months stay untouched until owner-directed.

**Unchanged invariants:** final sign-off, issuing, period unlocking, and filing stay app-only and attended; `RECONCILED` still means uploaded-statement-checked only; no new secret, scheduled job, or GitHub Actions workflow is introduced by Phase C (the CI change only adds a disposable-Postgres test step using the service's throwaway credentials, like the existing suites).
