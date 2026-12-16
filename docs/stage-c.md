# Stage C — local verification record

The [Stage C SDD](proposals/sdd-stage-c-extensions.md) defines seven independent workstreams (C1–C7), each behind its own feature flag. Stage B is deployed (Fly v368, `57ae1c7`). This record covers **C5a only**, built and verified locally on a disposable database. Nothing here was pushed, deployed, or applied to production.

## C5a — Owner-selectable broad assignment batching (`REVIEW_BROAD_BATCH_ENABLED`)

Owner decision (2026-12-16): manual multi-select is the selection model for v1. The owner checks undecided entries in `/review/[id]`, picks **one explicit destination** from the same eligible choices as single-row assignment (active `STANDARD` projects for the saved business type, built-in `SHARED_OVERHEAD` / `PERSONAL`, or the explicit no-project choice), reviews an exact preview, and confirms. The legacy `UNATTRIBUTED` project is never offered as a fresh destination; a batch reversal restores it only when it was the exact recorded prior destination.

### What was added

- **Migration `20261216000100_assignment_batch`** — additive enum values `ASSIGNMENT_BATCH_APPLY` and `ASSIGNMENT_BATCH_REVERSE` on `ReviewActionType`. Local rehearsal only: applied on disposable `stagec_test` (5 migrations total) with `pnpm db:guards` (view, 4 functions, 25 triggers). **Not applied to production.**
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
- No production migration, no push, no deploy, no flag change; `REVIEW_BROAD_BATCH_ENABLED` is unset in production so the feature stays dark until enabled.
- C1–C4, C6, C7 remain unbuilt.
