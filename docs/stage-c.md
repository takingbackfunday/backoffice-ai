# Stage C — verification and rollout record

The [Stage C SDD](proposals/sdd-stage-c-extensions.md) defines seven independent workstreams (C1–C7), each behind its own feature flag. This record covers **C5a only**: built and verified locally on a disposable database, then deployed and enabled in production (record below).

## C5a — Owner-selectable broad assignment batching (`REVIEW_BROAD_BATCH_ENABLED`)

Owner decision (2026-12-16): manual multi-select is the selection model for v1. The owner checks undecided entries in `/review/[id]`, picks **one explicit destination** from the same eligible choices as single-row assignment (active `STANDARD` projects for the saved business type, built-in `SHARED_OVERHEAD` / `PERSONAL`, or the explicit no-project choice), reviews an exact preview, and confirms. The legacy `UNATTRIBUTED` project is never offered as a fresh destination; a batch reversal restores it only when it was the exact recorded prior destination.

### What was added

- **Migration `20261216000100_assignment_batch`** — additive enum values `ASSIGNMENT_BATCH_APPLY` and `ASSIGNMENT_BATCH_REVERSE` on `ReviewActionType`. Rehearsed on disposable `stagec_test` (5 migrations total) with `pnpm db:guards` (view, 4 functions, 25 triggers), then applied to production Neon (see rollout record).
- **Domain service `src/lib/domain/broad-batch.ts`**:
  - `assignmentBatchChoices(db, userId, reviewId)` — active assignable destinations plus the explicit no-project choice; scoped by review ownership and saved business type.
  - `previewAssignmentBatch(db, userId, reviewId, input)` — 1–500 distinct in-review rows, one target (`projectId` or `null`). Reports eligible count, per-currency totals, blocked rows with reasons (split, linked, locked period, active tax allocation, non-draft tax close for the account/year, already at target), pending payment-suggestion count, affected draft closes, and row versions. Fingerprints scope + business type + target record + preview into `previewVersion`.
  - `commitAssignmentBatch(db, userId, reviewId, input)` — inside `withReceipt` (serializable, idempotent, one receipt, resets review status to `IN_PROGRESS`): locks rows, re-runs the preview in-transaction, refuses any blocked row, checks `previewVersion` and every `expectedVersions` entry, updates only `workspaceId` (amounts, categories, splits untouched), records `ASSIGNMENT_BATCH_APPLY`.
  - `reverseAssignmentBatch(tx, userId, receipt, write)` — correction path through `/api/reviews/receipts/[receiptId]/reverse`: restores the exact prior `projectId` per row (including `null` and legacy `UNATTRIBUTED`), after scope/version/period-lock/allocation/protected-close checks; refuses if a prior destination was deactivated or is no longer assignable for the current business type. Records `ASSIGNMENT_BATCH_REVERSE`.
- **Routes** (`src/app/api/reviews/[id]/assignment-batch/{preview,commit}/route.ts`): `GET`/`POST` preview and `POST` commit, gated by `REVIEW_PILOT_ENABLED` (kill switch) **and** `REVIEW_BROAD_BATCH_ENABLED=1` (default off). `reviewDetail` exposes `features.broadBatch` for the UI.
- **UI** (`src/components/review/assignment-batch-dialog.tsx`, `review-queue-list.tsx`, `review-workspace.tsx`): when the flag is on, undecided items get a selection checkbox and a selection bar; the dialog loads destinations, previews the selected rows for the chosen destination, lists blocked rows with reasons and offers **Uncheck blocked entries**, shows the exact eligible count and per-currency totals, confirms through the shared receipt hook, and displays the assignment receipt. Flag off renders the Stage B UI unchanged.
- **No inference:** no grouping, defaults, or auto-selection from payee, description, category, or amount; the destination is always an explicit owner choice.

### Verification (local disposable Postgres `stagec_test`)

- `pnpm test:splits-postgres` — 13 files / **73 tests passed** (67 existing + 6 new: `broad-batch.postgres.ts` choices/blocks/commit/idempotency/reversal, and `broad-batch-routes.postgres.ts` flag gate + tenant/owner gates + route commit).
- Chrome dialog test `assignment-batch-dialog.browser.test.tsx` passed (preview, blocked-row uncheck, confirm, receipt).
- `pnpm exec tsc --noEmit` clean apart from the two pre-existing test-file error clusters (`work-order-row.browser.test.tsx`, `rule-service.test.ts`).
- `pnpm lint` — 0 errors (73 pre-existing warnings).
- `pnpm test` — 181 files / **1,771 tests passed** (1,770 existing + 1 new Chrome dialog test).
- `pnpm validate:sql` — 26 raw queries OK; `pnpm run build:capabilities --check` — 58 capabilities unchanged; `pnpm build` passed.

### Not done / deferred

- C5b (multi-category batches and rule dry-run) and C5c (tax-close bridge) are not built.
- C1–C4, C6, C7 remain unbuilt.

## Production rollout record (2026-12-16, owner-approved "proceed")

- **Push / deploy:** `3c61d1a` pushed to `main`; GitHub CI and Deploy to Fly.io both succeeded. Fly **v369** live from `3c61d1a`.
- **Migration:** rehearsed on a Neon temporary branch `br-royal-hat-alyqkeyr` (parent `br-lingering-tooth-aln5sbf3`, project `steep-frost-95906057`, `neondb`): verified 10 `ReviewActionType` values, 4 existing migration rows, 16,287 transactions unchanged. Applied to production with `complete_database_migration(apply_changes=true)`; temp branch deleted. Recorded `_prisma_migrations` row `20261216000100_assignment_batch` with checksum `2c6d50a6…c318ec1f` (5 finished rows total). Verified prod enum has both new values, 25 guard triggers intact, 16,287 transactions unchanged. No guard scripts reapplied (additive enum only).
- **Flag:** `fly secrets set REVIEW_BROAD_BATCH_ENABLED=1 -a backoffice-ai` → Fly **v370**, health check passing (`/api/health` ok), `/sign-in` 200, `/review` 307 → sign-in without auth.
- **Not done:** signed-in production browser smoke of the batch UI (select undecided rows → choose destination → preview → confirm → receipt) and a first real batch on GMAS/U4/U5 (owner decision only; no inferred assignments). `REVIEW_BROAD_BATCH_ENABLED=0` or removing the secret rolls the feature back without a deploy; `REVIEW_PILOT_ENABLED=0` remains the `/review` kill switch.
