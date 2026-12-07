# Checkpoint A report — Ledger lines & splits core (Phase 2)

**Date:** 2026-12-07 · **Commits:** `725f61c` (ledger libs + tests), `33f4d32` (schema + view) · **Runtime:** Node 20.20.2
**Status:** complete. No DB push, no deploy, no flags — the schema lives in the tree only. No behavior change in the running app (v329 untouched).

This is Checkpoint A of [`roadmap-accounting-depth-phase-two.md`](./roadmap-accounting-depth-phase-two.md) §3: the split model and the shared ledger-line expansion, provable without a database. Nothing from Checkpoint B was started (no service, no routes, no classifier changes, no MCP, no UI).

## Deliverables

| File | Contents |
|---|---|
| `src/lib/ledger/ledger-lines.ts` | SDD §3.9 `LedgerLine` contract; pure expansion (unsplit row → one line; split row → one line per split, none for the parent; `lineId = transactionId` or `${transactionId}:${splitId}`); `loadLedgerLines()` usable with no split rows present (Checkpoint E path: `lines = transactions`) |
| `src/lib/ledger/splits.ts` | Pure validation (2–50 non-zero lines, mixed signs, `Σ lines === parent` exactly, ownership inputs, matched-movement refusal); `HAS_SPLITS` / `SPLIT_REVISION_CONFLICT` refusal predicates; CAS intent on `Transaction.splitRevision`; the pinned unsplit/sortOrder semantics |
| `src/lib/ledger/*.test.ts` | 28 colocated tests incl. mulberry32 property tests: 300 random fixtures for the Σ invariant (exact decompositions accepted, one-cent mutations rejected), 200 fixtures for expansion total preservation, line-count/ownership/CAS/patch unit coverage |
| `prisma/schema.prisma` | Additive only (+31 lines, 0 deletions): `TransactionSplit` + back-relations on `Category`/`Workspace`/`Debt`; `Transaction.splitRevision Int @default(0)`; `AllocationSet.sourceSplitRevision Int?`; `AllocationLine.splitId String?` (SDD §2.2, exact) |
| `docs/sql/ledger-line-view.sql` | Idempotent `"LedgerLine"` view for raw-SQL consumers (disposable databases only for now) |

## Pinned semantics (the SDD's implicit corners, decided here)

1. **Unsplit / remaining line count ≠ 1.** A write never removes the last line. Exactly one remaining line is the UNSLIT promotion — and only if that line equals the parent amount exactly (`Transaction.amount` is immutable, so a $1,600 parent cannot be restored from a $1,800 line). The line's `categoryId`/`workspaceId` move up to the parent and the split rows are deleted. Remaining count ≥ 2 → the row stays split and the parent stays cleared. Remaining count 0 → `INVALID` (refused upstream by `splitSaveIntent`); a caller never gets to leave a row with neither splits nor a parent category silently. Tested in `splits.test.ts` (`split save intent — pinned semantics`, `validateUnsplitLine`).
2. **Parent restoration source.** Promotion restores only `categoryId` and `workspaceId`. The legacy `category` string label is always cleared and never restored: split lines store no label, and inventing one (e.g. the category name) would fabricate data. The UI already falls back to `categoryRef.name`.
3. **`sortOrder` rules.** Writers persist the UI order as `sortOrder` 0..n-1 (`assignSplitSortOrder`); readers order by `(sortOrder, id)` (`orderSplitLines`), so the same rows always expand identically. `sortOrder` never affects arithmetic. Tested for both writer and reader sides, including "expansion does not mutate the input order".
4. **Mixed-sign display.** Line amounts are signed integer cents exactly as stored; no debit/credit normalization and no sign flipping anywhere in the pipeline. Display uses the signed formatting boundary (`centsToString`/`toDisplay` in `tax-close/types`) at the edge, so `+$1,800.00 / −$200.00` renders with its own sign. Locked by the canonical example test (`+$1,800 rent / −$200 repair` against `+$1,600`).
5. **`lineId` format.** `transactionId` for unsplit lines; `${transactionId}:${splitId}` for split lines. Split ids are cuids (no colons), so the id is unambiguous; consumers must treat ids as opaque and split on the first colon if they parse at all.
6. **Empty `splits` array ≡ omitted.** Both mean "not a split row": one line from the transaction itself. This is what lets Checkpoint E run unchanged before B.
7. **Zero-amount transactions.** A zero parent is permitted only when the mixed-sign lines sum to it exactly (`+x / −x`); every *line* must still be non-zero. No extra parent-zero restriction was invented.
8. **`ok` includes ownership.** `validateSplits`/`validateUnsplitLine` report foreign ids in `unownedIds` and set `ok: false` even when the arithmetic is valid, so a caller that only checks `ok` can never write a foreign reference. Callers map `unownedIds.length > 0` → 404 (no leakage), other errors → 400.
9. **SQL view extras (recorded deviation).** `"LedgerLine"` carries one column more than the TS contract: `userId` (from the account), so raw-SQL consumers apply owner filters without a join (standing rule 5). `date` is the `timestamp(3)` day truncated directly to `date` — no timezone conversion, matching the UTC-calendar-day rule; `amountCents` is `numeric(12,2) × 100` cast to `bigint` (exact; drivers return it as string/BigInt).

## Verification evidence (2026-12-07, Node 20.20.2)

| Check | Command | Result |
|---|---|---|
| Schema valid | `pnpm prisma validate` (dummy URLs) | valid; diff is +31/−0 |
| Client generates | `pnpm prisma generate` (dummy URLs) | OK (local, gitignored) |
| Lint | `pnpm lint` | 0 errors; 86 pre-existing warnings, none in new files |
| Tests (full) | `CI=true pnpm vitest run --no-file-parallelism` | **112 files / 1,321 tests passed** |
| Tests (default parallel, same command aside) | `CI=true pnpm test` | 1,319/1,321 — 2 failures in `src/worker/takeover-observer.test.ts` (load flake, see below) |
| Timezones | `pnpm test:tz` | 115 passed (LA + Auckland) |
| Capabilities | `pnpm run build:capabilities --check` | 51 capabilities, no missing sidecars, no file changes |
| Build | `DATABASE_URL=… DIRECT_URL=… pnpm build` | compiled successfully |
| Raw SQL | `pnpm validate:sql` against a pushed schema | 21 raw queries OK |
| Disposable PG | local PG 17 on `127.0.0.1:55432`, `prisma db push`, view applied **twice**, fixture rows | idempotent; 3 lines for 2 rows (split parent excluded); `Σ amountCents = 170,000` = `Σ Transaction.amount × 100`; mixed signs preserved (`−20,000`) |
| TS ↔ SQL parity | throwaway `tsx` script comparing `loadLedgerLines()` with the view on the same fixtures | 3/3 lines byte-identical (`mismatches: []`) |

The disposable cluster was stopped and deleted after the checks; production was never contacted. `Transaction.amount` was confirmed `numeric(12,2)` and `Transaction.date` `timestamp(3)` in the pushed schema — the view's `::date` truncation has no timezone hazard.

**On the local flake:** `src/worker/takeover-observer.test.ts` drives the locally installed Chrome with synthetic events and times out under machine load (different tests each run: 8 → 6 → 2 → 0). It passes 38/38 in isolation with `CI=true`, and the full suite is green under `CI=true` timeouts with file parallelism disabled. This is handover gotcha 2 (local suites can flake under load; CI is the source of truth) — nothing in the checkpoint touches that path.

## Discipline checks

- **No DB push.** The only database touched was a throwaway local PostgreSQL cluster created for verification and deleted afterwards; `prisma db push` was never run against Neon or any shared branch.
- **No behavior change.** No existing module imports `src/lib/ledger/*`; no routes, UI, flags or MCP tools changed; `LEDGER_SPLITS_ENABLED` is not defined in code. The new Prisma client was regenerated locally only.
- **Node 20.** Every command above ran on 20.20.2 (`nvm use 20`); no Node 21+ API is used (plain loops/sorts, no `Map.groupBy`/`Object.groupBy`/`Promise.withResolvers`/`Array.fromAsync`).
- **No push/deploy/flag changes.** Local commits only.

## Open items carried into Checkpoint B

1. **DB-side Σ enforcement (PRD R6.1 says "in the pure core and the database").** No constraint/trigger exists yet and the SDD schema shows none. Recommend B adds a deferred constraint trigger (per transaction, check on `TransactionSplit` insert/update/delete) in a `docs/sql` script and exercises it in the disposable-Postgres splits suite; until then the pure core + the (future) single transactional write path are the enforcement.
2. **H2 push sequencing.** The Phase 2 schema addition (`TransactionSplit` + `splitRevision` + allocation fields) needs its own temp-branch rehearsal and explicit H2 confirmation before any flag work — this checkpoint deliberately applies nothing.
3. **View tests.** The view is verified manually (above); B's disposable-PG suite should apply `docs/sql/*` after `db push` and add parity fixtures so the view and the TS expansion stay locked together.
4. **Refusal wiring.** The `HAS_SPLITS` predicate is pure and tested here; wiring it through the writer inventory (rules apply, cascades, inline edits, `update_transaction`, change sets, property intents, movement matching) is Checkpoint B scope.
