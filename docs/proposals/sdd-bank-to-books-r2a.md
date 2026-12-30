# SDD: Bank-to-books — R2a (Close-scoped movement-match guard hardening)

**Implemented · 28 December 2026 · R2a-1/2 `a158331`, R2a-3 `46eea16`**
**Based on:** [PRD §6 R2](prd-bank-to-books.md) · [Increment 1 §6](sdd-bank-to-books.md) · [Status](../bank-to-books/STATUS.md)

> This contract describes the 28 December close-scoped safeguards. Baseline findings and line references describe `23acbdb`. For subsequent owner review, recovery and confirmation, see [R2 in the roadmap](../bank-to-books/ROADMAP.md#repeated-work-and-accountant-evidence) and [recorded rollout](../bank-to-books/STATUS.md#recorded-rollout).

## 1. Decision and scope

The proposer and writer shipped as one code change; reader parity followed separately.
See [writer race cases](../../src/lib/tax-close/movement-write.postgres.ts),
[Financial Statements reader cases](../../src/lib/financial-statements/load.test.ts)
and [Tax Close report](../../src/lib/tax-close/report.ts).

| Slice | Change | Why |
|---|---|---|
| **R2a-1** | Proposers exclude split legs | Today both proposers emit pairs the writer must reject (`409 HAS_SPLITS`) |
| **R2a-2** | Coordinate writer and final approval; guard both leg dates | Concurrent applies can reuse a leg; today locked dates depend on DB guards |
| **R2a-3** | Distinguish repeated fetches of one match from separate close decisions. Surface skipped matches and align split checks. | Silent skips and inconsistent live report treatment |

**Kept deliberately close-scoped** (Increment 1 §6): a leg may still be
matched once in Close A and once in Close B. Widening to global leg uniqueness,
linking FS to a close, a web confirm UI, an unmatch endpoint, and freezing
amount/date edits on matched legs are all out of scope (§7).

## 2. Grounded behaviour at `23acbdb`

`src/`, `prisma/` and `docs/sql/` are unmodified vs HEAD. The only production
`MovementMatch` write site in the codebase is `prisma.movementMatch.create`
inside `applyMovementMatch` (`src/lib/tax-close/service.ts:1608`); every other
`.create/.update` on the model is test-fixture code.

| Entry point / reader | Path | Behaviour today |
|---|---|---|
| **Writer (only)** MCP `apply_movement_match` | `src/lib/mcp/finance-tools.ts:781-782` → `src/lib/mcp/tax-close-data.ts:220-221` → `applyMovementMatch` `service.ts:1514-1621`. **No REST writer exists.** | Validates ownership, in-close accounts, different accounts/same currency, outflow→inflow, `matchedCents = min leg`, exact remainder, kind from account types, tax-year dates, split legs `409 HAS_SPLITS` (`:1546-1550`), then per-close leg-reuse check (`:1585-1606`) and create. **No `$transaction`, no row locks, no close-status check, no app-level period-lock check.** |
| Proposer REST `POST …/movements/propose` | `src/app/api/finance/tax-close/[closeId]/movements/propose/route.ts:17` → `proposeCloseMovements` `service.ts:1439-1466` | Loads **all** in-scope transactions (`:1451-1455`, no splits selected) into the pure proposer. Split legs are proposed, then rejected by the writer. |
| Proposer MCP `propose_close_movements` | `finance-tools.ts:763-764` → `tax-close-data.ts:203-204` → same service fn | Same defect. `includeMatched` excludes legs matched **in this close only** (`:1446-1450`). |
| Proposer hint in Tax Close assessment | `src/lib/tax-close/report.ts:168-172` (`assessTaxClose` → `movementReview`) | Calls the pure proposer directly on transactions that **do** select splits (`:235`) but drops that fact in the mapping. Same defect, third caller. |
| Pure proposer | `src/lib/tax-close/movements.ts:48-86` | Exact-opposite, cross-account, same-currency, unique-both-ways, date window. `MovementLeg` (`:12-20`) has **no split field**, so it cannot exclude splits. |
| Tax Close report reader | `report.ts:229` (per-close fetch), validation `:255-264` | Revalidates sign/account/currency/amounts and per-close leg counts, but **never checks splits** — a split+match row (only reachable by race or direct DB write today) is treated as matched here while FS drops it. |
| FS loader reader | `src/lib/financial-statements/load.ts:486-529` | Fetches matches by `userId` + leg ids with **no `closeId` filter** (`:486-489`); counts legs across **all** closes (`:490-494`). Exact duplicates in two overlapping closes → `legCounts ≠ 1` → **both silently skipped** (`:513`). Split legs silently skipped (`:507`). Skip emits no note. One-leg-in-scope skip is the documented asymmetry (`:498-502`) and stays. |
| Conservative blockers (any close) | `src/lib/ledger/splits-service.ts:135-143,229`; `src/lib/fixed-assets/service.ts:623-629`; `src/lib/transactions/delete-transactions.ts:141,185-191`; `src/lib/tax-warnings/service.ts:38-44` | Split-write, fixed-asset promotion and transaction deletion refuse a matched leg; warnings suppress matched rows. All fail-safe (over-block, never under-block). **No change proposed.** |
| Schema | `prisma/schema.prisma:2049-2067` | `closeId` required, `onDelete: Cascade` (`:2053`); **no unique constraint** on legs — duplicate-leg protection is entirely the writer's check-then-create. |
| Period-lock DB backstop | `docs/sql/period-lock-guard.sql:106-108,208` (both legs checked on insert/update/delete) | Where guards are installed, a locked-leg create already fails at the trigger and MCP maps the message (`finance-tools.ts:311-312`). The writer has no app-level typed guard, so behaviour differs when guards are absent (dev/test DBs) and lock-setting races are not closed at app level. |

### Reproduced-in-source defects (the reason for R2a)

1. **Duplicate legs under concurrency.** Two concurrent applies sharing a leg
   (different partners, or an exact retry whose response was lost) both pass the
   `sameLegs` read (`service.ts:1585-1606`) and both create. Readers then see
   `legCounts = 2` and silently drop **both** matches (`load.ts:513`,
   `report.ts:258-259`) — the owner is told nothing.
2. **Split/match race.** `applyMovementMatch` checks splits without locking;
   `writeSplits` locks the transaction row (`splits-service.ts:208`) then checks
   matches (`:229`). Interleaving: apply sees no splits → split-write commits →
   apply creates a match on a split leg. FS drops it (`load.ts:507`); Tax Close
   report accepts it (`report.ts:255-264`). The two reports diverge.
3. **Finalized closes still mutate.** `status: 'RECONCILED'` closes and closes
   with a finalized (`isDraft: false`) snapshot accept new matches, while
   `updateTaxClose` (`service.ts:667-672`) and attestation
   (`requireAttestableClose`, `:944-954`) both refuse exactly those states.
4. **Split proposals.** Both proposers map split parents as ordinary legs, so
   `propose_close_movements` / `movementReview` can return pairs guaranteed to
   fail at apply time.
5. **Cross-close FS silence.** Overlapping closes (acknowledged product state,
   Increment 1 Slice D) can each hold the identical match; FS counts legs across
   closes and drops them with no note, changing classification invisibly.

## 3. Before / after

```text
BEFORE
  propose (REST + MCP + report hint)
      legs incl. split parents --> exact-opposite pairs
                                    \-- pairs the writer rejects (HAS_SPLITS)

  apply_movement_match (MCP only writer; no REST writer)
      read close -> read legs -> read splits -> validate -> read sameLegs -> create
        |  no transaction, no locks, no status check, no app lock check
        |-- concurrent applies, same leg   -> both pass -> 2 rows, readers drop both
        |-- vs split-write on a leg       -> split commits, then match created on split
        `-- no app guard for finalized close or locked leg (DB trigger may reject)

  readers
      Tax Close report: per-close matches, no split check -------- accepted
      FS loader:        any-close matches, legCounts across closes - dropped, silent
                        split legs -------------------------------- dropped, silent

AFTER R2a
  propose: test uniqueness before excluding split pairs; no artificial certainty
  apply:   ONE transaction, fixed lock order (see §4 R2a-2):
           shared period gate -> TaxClose FOR UPDATE -> accounts -> leg rows
           (id order via lockRows) -> re-read + ALL existing validations unchanged
           -> exact natural-key replay? return it
           -> finalized close? 409 CLOSE_FINALIZED | locked leg? 409 PERIOD_LOCKED
           -> create + advance close revision timestamp -> commit
  readers (separate): same DB id twice -> one record
                      separate close decisions -> no automatic winner
```

## 4. Design

### R2a-1 — Exclude split legs from proposers

- Require a `hasSplits` boolean on each `MovementLeg`; update fixtures.
  `proposeMovementMatches` counts all plausible counterparts first, then
  rejects any pair with a split leg. Unconsumed IDs remain unmatched.
- `proposeCloseMovements` (`service.ts:1451-1463`) adds a split count to its
  select and maps `hasSplits` per leg. Applies equally when
  `includeMatched: true` — a legacy split+match pair is never re-proposed.
- `assessTaxClose` mapping (`report.ts:169-172`) sets `hasSplits` from the
  already-selected `splits` (`tx.splits?.length`, optional-chained per the
  narrower-mock precedent at `report.ts:352-356`).
- **Semantics pinned:** removing one plausible split counterpart must not
  turn a previously ambiguous merchant refund into a transfer suggestion.
  Exact opposites remain candidates only; current owner confirmation applies.
- Proposers stay read-only: **no** status or lock guard is added (proposing over
  a finalized/locked close writes nothing and remains useful for review).

### R2a-2 — Transactional writer with lock ordering

`applyMovementMatch` keeps every existing validation, message, status code and
ordering of checks relative to each other; only the execution envelope changes.
Cheap input validation (idempotency key shape, integer cents, from ≠ to, kind
enum — `service.ts:1515-1530`) stays pre-transaction. Everything from
`requireClose` onward moves inside one `prisma.$transaction` on the
transaction client, in this fixed order (mirroring `updateTaxClose`
`service.ts:658-672` and `writeSplits` `splits-service.ts:195-229`):

1. `acquirePeriodLockGate(txn, userId, false)` — shared advisory gate
   (`src/lib/period-locks/guard.ts:20-23`), first, exactly as
   `createTaxClose`/`updateTaxClose`/`deleteOwnedTransactions` do. Serializes
   against lock-setting (exclusive) for the whole transaction.
2. Lock the close row: `SELECT id FROM "TaxClose" WHERE id = … AND "userId" = … FOR UPDATE`
   (raw-SQL precedent `:661`), then re-read the close **inside** the transaction.
   Zero rows locked or close missing → `404 Record not found.` (foreign and
   missing indistinguishable, as today). Serializes against `updateTaxClose`
   (same `FOR UPDATE`) and `upsertStatementPeriod` (`FOR SHARE`, `:848`).
3. Lock owned close accounts in existing `lockCloseAccounts` order before
   locking legs. Use transaction-bound queries throughout (`requireClose`
   at :67 currently uses global Prisma). Then
   `lockRows(txn, userId, [fromId, toId])` (`src/lib/domain/scope.ts:56-61`) —
   locks both leg rows `ORDER BY t.id FOR UPDATE OF t`, serializing against the
   split writer (explicit `lockRows`, `splits-service.ts:208`), fixed-asset
   promotion, and any plain `UPDATE` of a leg (implicit row lock). Its
   `DomainError` 404 is mapped to `TaxCloseServiceError('Record not found.', 404)`
   following `lockCloseAccounts` (`service.ts:75-82`) so the MCP/REST error
   surface is unchanged.
4. Re-read both legs, splits, and all validation inputs **after** locking, on
   `txn`. All existing rules/messages apply verbatim, including
   `409 HAS_SPLITS`.
5. Compare both directed IDs, kind, matched **and remainder** cents within
   this close (`:1585-1606`). Only a single unambiguous exact replay returns
   the existing row; multiple legacy matches or any other leg reuse →
   `409`. **Replay is checked before the new guards** (decision D2, §5): a retry
   of an already-applied match still succeeds after the close finalizes or the
   period locks, because it writes nothing — lost-response safety, same
   principle as PRD C2.
6. New guards, write path only:
   - `close.status ∈ {DRAFT, NEEDS_REVIEW}` and no `isDraft: false` snapshot,
     else `409 CLOSE_FINALIZED` — copied from `requireAttestableClose`
     (`:947-952`) with a movement-specific message (that helper's wording names
     attestation, so it is not reused as-is; either a small local guard or a
     parameterized subject — implementation detail, same behaviour).
   - `assertDatesUnlocked(txn, userId, [fromTx.date, toTx.date])`
     (`guard.ts:43-47`) → typed `409 PERIOD_LOCKED`. Both legs, mirroring the
     SQL trigger (`period-lock-guard.sql:106-108`). Unconditional call, matching
     `attestStatementPeriod`/`writeSplits` precedent (no `PeriodLock` row →
     no-op); the installed DB trigger remains backstop.
7. Create the match and advance the close `updatedAt` monotonically in
   the same transaction, never on replay. Previously loaded edit forms
   can now correctly report stale state. No close status change.

**Final approval must participate.** `report.ts:931–967` currently reads
the close then locks accounts under Serializable; only `lockThrough` takes
the exclusive period gate. A close lock in the writer alone is insufficient.
In the snapshot path lock the same owned close **before** accounts, after
any period gate. Keep Serializable and the preview-hash check. If approval
waited on a committed match, the changed close row forces a stale snapshot
to abort or the refreshed fingerprint rejects the old preview. If approval
wins, the waiting writer reads the finalized snapshot after locking under
Read Committed. Keep all guarded writer reads after lock acquisition.
Test both orders with real barriers (W14); if the invariant cannot be
demonstrated, stop. Map serialization/deadlock conflicts to reload/retry;
do not automatically resubmit approval. MCP currently returns safe messages,
not HTTP status fields (`finance-tools.ts:313–320`); 409s here are service errors.

**Unchanged:** MCP tool name/schema/output (`tax-close-data.ts:107-115,220-221`
— no catalog baseline change), `idempotencyKey` remains validated-only with
natural-key semantics, `reviewerUserId` handling, all `400` messages, partial
matches (`matchedCents = min leg`, remainder arithmetic), cross-close
duplicate matches remain allowed in the writer.

### R2a-3 — Reader parity (FS loader + Tax Close report)

- **FS loader** (`load.ts:85–90,486–529`): the OR query can return the
  *same row* in two 4,000-ID chunks. Before leg counting deduplicate
  by persisted match ID only; sort by ID. Different records, even with
  identical economics, are separate decisions. Do not select the smallest
  ID as an authority. Keep conflicting legs unclassified as movements.
  A match skipped while **both legs are in scope**
  (conflicting legs after dedup, split leg, same account, currency mismatch,
  sign/amount invalid) pushes one deterministic line onto the existing
  `notes` array (`load.ts:47-49`, returned at `service.ts:446` — no new UI).
  The one-leg-in-scope boundary (`:498-502`) stays silent and unchanged.
- **Tax Close report** (`report.ts:255-264`): skip a match when either leg has
  splits (`from.splits?.length` / `to.splits?.length`, optional-chained),
  matching FS `load.ts:507`. Affects only rows that today diverge between the
  two readers.
- Stored snapshots are untouched: they render stored payloads verbatim
  (Slice C precedent, `service.postgres.ts:454-459` test pattern). Live FS
  previews affected by duplicate fetches and split-match report changes
  require before/after amount and fingerprint comparisons before approval.

## 5. Approval boundaries

These five decisions record the writer review. D3 retains no automatic winner;
the historical deferral of reader changes was resolved by R2a-3, not by
choosing one close. Nothing here authorizes further changes or deployment.

| # | Decision | Recommendation | If the owner chooses otherwise |
|---|---|---|---|
| D1 | Split counterpart | **Keep ambiguity**, never propose a split pair | Removing it first could manufacture a unique pair. |
| D2 | Exact replay vs new guards: replay of an applied match after finalization/locking returns the row, or `409`? | **Replay first** (writes nothing; lost-response safe) | Guards first: simpler fail-closed story, but a client that lost the original response can never confirm its write. |
| D3 | Separate close decisions | **No automatic winner**; defer reader changes | Selecting a close requires a new scope decision. |
| D5 | Shared close lock and revision advance on create | **Required with writer hardening** | Without coordination, hold R2a-2. |
| D4 | New `409 CLOSE_FINALIZED` / `409 PERIOD_LOCKED` on previously-succeeding calls | **Accept** — this is the hardening; `PERIOD_LOCKED` may already occur via DB trigger where guards are installed | Deferring either guard splits R2a-2; the concurrency locks (the core fix) are independent of both. |

Hard stops during implementation: needing a schema/unique-index migration, a
new REST writer or web UI, global (cross-close) leg uniqueness, or any MCP
schema/output change → stop and return for a new decision. `deleteTaxClose`
concurrency (delete waits on the close lock, then cascades a just-created
match) and the sibling `applyAllocation` lock/status gaps
(`service.ts:310-421`) are **observed, out of scope** (§7).

## 6. Adversarial acceptance matrix

Unit suites: `movements.test.ts`, `service-close.test.ts` (mock harness already
provides `$transaction`, `$queryRaw`, `periodLock.findUnique`,
`closeSnapshot.findFirst` — `service-close.test.ts:46-120`), `report.test.ts`,
`classify.test.ts`, `tax-close-data.test.ts`, `finance-catalog-contract.test.ts`.
Disposable-Postgres: extend `phase-c.postgres.ts` (applies
`period-lock-guard.sql` itself) for writer concurrency;
`financial-statements/service.postgres.ts` for FS cases. No production data.

### Writer (R2a-2)

| # | Case | Pass condition |
|---|---|---|
| W1 | Two concurrent applies, same leg, different partners (PG, `Promise.all`) | Exactly one row persisted; loser `409`; **no** duplicate-leg state reachable under repetition |
| W2 | Two concurrent exact applies (lost-response retry storm) | Both resolve the same `matchId`; exactly one row |
| W3 | Apply vs split-write on a leg, both orders (PG) | Split first → apply `409 HAS_SPLITS`, no row. Match first → split-write `409 SPLIT_MATCHED_MOVEMENT` (existing `splits-service.ts:141`), no split rows. Invariant: no leg is ever both split and matched |
| W4 | Apply on `RECONCILED` close | `409 CLOSE_FINALIZED`, zero rows (mirrors `phase-c.postgres.ts:206-212` attestation pattern) |
| W5 | Apply on `DRAFT` close with finalized snapshot | `409 CLOSE_FINALIZED`, zero rows |
| W6 | Apply on close with draft snapshot only | Succeeds (parity with `updateTaxClose` `:670-672`) |
| W7 | Either leg date ≤ `lockedThroughDate` | `409 PERIOD_LOCKED` naming the locked date; zero rows; unlocked-partner case also refuses |
| W8 | Exact replay after finalization and after locking (per D2) | Returns existing `matchId`; zero new rows |
| W9 | Foreign/missing close or leg; leg of another owner | `404 Record not found.` indistinguishable; no raw `DomainError`/Prisma error leaks; zero rows |
| W10 | Existing validation battery (same-account, cross-currency, wrong sign, `matchedCents ≠ min leg`, remainder mismatch, kind mismatch, outside tax year, empty/oversized idempotency key, pre-split leg) | Unchanged `400`/`409 HAS_SPLITS` messages; existing `service-close.test.ts:427-486` passes |
| W11 | Concurrent applies with leg ids in reverse order, and apply ∥ `updateTaxClose` account removal | Serialize on close-then-legs-by-id order; complete without deadlock/timeout; final state satisfies W1 invariant |
| W12 | Concurrent `deleteTaxClose` with apply | No partial/corrupt rows (cascade is atomic); outcome is either match-created-then-cascaded or apply `404` — pinned as documented residual (§7), not asserted as success persistence |
| W13 | Same pair applied in two different closes (sequential) | Both succeed (**close-scoped semantics preserved**, per D3 companion behaviour in FS F1) |
| W14 | Apply vs `approveFinalTaxClose` with and without lock-through, each order | Never freeze an obsolete preview and also accept the new match. One side sees stale/finalized/locked; no partial writes. |
| W15 | Legacy same-close duplicates; stale form after match | Ambiguous replay rejected. Only a new match advances `updatedAt`; an earlier edit token fails. |

### Proposer (R2a-1)

| # | Case | Pass condition |
|---|---|---|
| P1 | Split outflow leg + unsplit exact inflow | No match proposed; split id in `unmatchedTransactionIds` |
| P2 | Split inflow leg (card settlement) | No match proposed |
| P3 | Split counterpart + one unsplit counterpart, same amount | Ambiguous in either direction; no proposal (D1) |
| P4 | `includeMatched: true` with a legacy split+match pair | Still not proposed |
| P5 | Two unsplit counterparts (ambiguity), unequal legs, outside window, cross-currency, same account | Unchanged: no proposal (existing `movements.test.ts` battery) |
| P6 | `assessTaxClose` movement review over a split pair | `proposedCount` excludes it (same pure function; direct test optional — none exists today) |

### Readers (R2a-3) and scope

| # | Case | Pass condition |
|---|---|---|
| F1 | Identical economics in two overlapping closes | Two persisted IDs, no winner; FS notes conflict. Both close reports keep their own decision. |
| F1b | One persisted match with legs in different 4,000-ID chunks | Count once by ID; same result and fingerprint as a single fetch. |
| F2 | Conflicting matches for one leg in two closes (different partner/amount) | FS skips the movement bucket for that leg (today's fail-closed) **and** preview `notes` name the leg; no preview error; Tax Close reports still use their own close's match |
| F3 | Legacy split+match row (direct insert, PG) | FS skips + notes; Tax Close report skips (parity) — matched cents no longer excluded in either reader |
| F4 | Only one leg in FS account scope | Silent, unchanged asymmetry (existing `classify.test.ts` out-of-scope pin) |
| F5 | Partial match −110/+100; `matchedAmount` edited after freeze | Slice C behaviour unchanged (existing `service.postgres.ts:401-460`); frozen snapshot bytes identical after release |
| F6 | Leg amount edited post-match so `matchedCents > min leg` | Both readers skip the match (FS + note); no crash, no negative remainder |
| S1 | MCP schema abuse: injected `userId`, extra keys, `matchedCents: 0` | Rejected by existing strict schema (`tax-close-data.ts:107-115`; `tax-close-data.test.ts:166-175`); catalog baseline byte-identical |

## 7. Out of scope / residual risks

**28 December baseline.** The list below records the limits of R2a at the time.
On 29 December `fd67401` added owner review, `d009748` added attended unmatch
for editable closes and matched-leg edit safeguards, and `05fb0f8` added Tax
Close confirmation. Close deletion now locks the close but can still remove its
matches. [Current limits](../bank-to-books/STATUS.md#known-limits-and-outstanding-checks)
take precedence over these findings.

- **Global leg uniqueness & FS↔close linkage** — deferred by design (Increment 1
  SDD line 305). Residual: conflicting cross-close matches fail closed in FS
  with a note (F2); they do not silently pick a winner.
- **Unmatch/delete-match API** — none exists; removal is close deletion
  (cascade) only. A wrong match under a finalized close has no surgical fix —
  pre-existing, unchanged here.
- **Web confirm UI for transfers** (PRD R2) — R2a is its precondition, not part
  of it. No new UI in any slice.
- **Amount/date/account edits on matched legs** — not frozen. Readers already
  revalidate (sign, currency, amounts, leg counts); R2a-3 makes FS skips
  visible. Split-create, promotion and deletion remain blocked by existing
  any-close checks.
- **`applyAllocation` sibling gaps** — same missing status/lock guards observed
  at `service.ts:310-421`; separate slice if pursued.
- **`deleteTaxClose` race (W12)** — delete does not take the close lock first;
  worst case is success-then-cascade, never corruption.

## 8. Verification, rollout, rollback

Per slice, before merge: targeted unit suites above, relevant disposable-
Postgres suite, `pnpm validate:sql` (new raw queries mirror already-validated
`lockRows` and the `TaxClose FOR UPDATE` precedent), lint, build, and the
finance catalog contract test (must be unchanged). SQL guards
(`docs/sql/period-lock-guard.sql`) are **not** modified.

Rollout: writer and approval coordination together, proposer independently,
readers only after separate approval. Document stale forms, finalized/locked
errors, changed proposal counts and any live classification changes.
No schema rollback. Reverting the writer reopens the race; keep writes
unavailable until the guard is restored rather than silently weakening it.
