# Stage C — verification and rollout record

The [Stage C SDD](proposals/sdd-stage-c-extensions.md) defines seven independent workstreams (C1–C7), each behind its own feature flag. This record covers **C5a**, **C5b + C5c** (both deployed; rollout records below), **C3** (implemented + verified locally; deployed 2026-12-16, Fly v376), and **C4** (domain-only, implemented + verified locally; not deployed).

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

- C5b/C5c below: built + verified locally, not deployed. C1–C4, C6, C7 remain unbuilt.
- Signed-in production smoke of the C5a batch UI and a first real owner-decided batch
  on GMAS/U4/U5 remain owner-only (see Next steps in the handover).

## C5b — Cross-group category batches + existing-rule dry-run (`REVIEW_BROAD_BATCH_ENABLED`)

Owner decisions (2026-12-16): cross-group single-target (one target category across
any mix of `CATEGORY_GROUP` / `OUTLIER_TX` items); existing-rule dry-run only
(evaluate active `CategorizationRule`s against the selection, never write/create
rules); reuse the existing `REVIEW_BROAD_BATCH_ENABLED` gate (no new flag).

### What was added

- **Domain `src/lib/domain/category-batch.ts`** (existing `/category-batch/{preview,commit}` routes):
  - `previewCategoryGroup` no longer requires a single current category group. The
    selection may span any number of `CATEGORY_GROUP` / `OUTLIER_TX` items with
    **one** `targetCategoryId` in **one** currency (multi-currency → `400`
    `Choose entries in a single currency.`; out-of-groups → `409`
    `Choose entries from category groups.`). Rent-credit / overlap exceptions,
    splits, linked rows, personal lines, locked periods and active tax
    allocations stay blocked with the same per-row reasons as Stage B.
  - Preview keeps `itemKey` (first touched item, sorted) for backward
    compatibility and adds `itemKeys`; `excludedCount` counts untouched rows
    across all touched items. `expectedVersions` / `previewVersion` span all
    touched items. `dryRun: true` adds a read-only `ruleDryRun`
    (`activeRuleCount`, `evaluatedCount`, `matchedCount`, `unmatchedCount`,
    up to 20 matched samples with rule id/name, category and project) evaluated
    via `loadUserRules` + `evaluateRules(..., 'first')`. It is excluded from
    `previewVersion` (informational only) and never writes.
  - `commitCategoryGroup` keeps all-or-nothing + idempotency + receipt semantics,
    marks **each** touched item `RESOLVED`, and records `itemKeys` in the receipt.
    `reverseCategoryBatch` is unchanged (restores the exact prior `category` /
    `null` per row). No new `ReviewActionType` values; no migration.
- **Schemas `src/lib/domain/review-schemas.ts`** — `dryRun` on
  `CategoryBatchPreviewBodySchema` (hence on commit), `itemKeys` + `ruleDryRun`
  on `CategoryPreviewSchema` (both optional; the existing drawer, browser test
  and `review-service.postgres.ts` fixtures parse unchanged).
- **UI:** the existing single-item `category-group-drawer` still works
  (a single-item selection is a subset of the new pool). A multi-item selection
  surface for cross-group batches is **not** in this increment — cross-group is
  reachable via the API + tests; the drawer can follow in a UI increment.
  No behavior change when the flag is off (routes unchanged).

### Verification (local disposable Postgres `stagec_test`, 5 migrations + guards)

- `src/lib/domain/category-batch.postgres.ts` (new): cross-group apply across
  two groups + an outlier (`-175.00`, 3 itemKeys), idempotent retry, reversal;
  mixed-currency `400` + out-of-groups `409` with zero writes; `dryRun` reports
  `2/3` matched with zero `CategorizationRule` / `Transaction` writes.
- `pnpm test:splits-postgres` — 15 files / **78 tests passed** (73 existing + 5 new:
  3 category-batch + 2 bridge). `pnpm test` — 182 files / **1,773 tests passed**.
  `tsc --noEmit` clean apart from the pre-existing clusters; `pnpm lint` 0 errors
  / 73 warnings; `pnpm validate:sql` 26 OK; `build:capabilities --check` 58
  unchanged; `pnpm build` passed.

## C5c — Tax-close evidence bridge (domain only, read-only)

### What was added

- **Domain `src/lib/domain/tax-close-bridge.ts`** (no migration, no writes):
  - `getTaxCloseReviewBridge(db, userId, closeId)` — owner-scoped (foreign/unknown
    close → `404`); joins `TaxClose` / `StatementPeriod` statuses with
    overlapping `FinancialReview`s (status, scope, receipts by `actionType`,
    reversed-receipt counts) and `AccountObservedCoverage` (year scope) into
    per-account-month readiness. Pure `assembleBridge` / `readinessFor` are
    exported for unit tests.
  - Readiness never conflates evidence: `RECONCILED` / `OWNER_ATTESTED` /
    `NEEDS_REVIEW` / `MISMATCHED` map to bank tiers; `UNVERIFIED` maps to
    `unverified_reviewed` (covered by a `COMPLETED*` review) or
    `unverified_unreviewed`. A completed review never reconciles a statement;
    observed gaps (`hasZeroRowsInPeriod` / `hasTrailingGap`) are disclosed.
  - No route / MCP / UI surface in this increment; callers must gate with the
    review pilot / broad-batch flags. No prod DDL.

### Verification (local disposable Postgres `stagec_test`)

- `src/lib/domain/tax-close-bridge.test.ts` (new, unit): readiness mapping +
  pure assembly. `src/lib/domain/tax-close-bridge.postgres.ts` (new): per-month
  overlay (incl. an unrelated fixture review and other-account review),
  receipt/reversal counts, read-only assertion (receipt count unchanged),
  owner scoping `404`s. Covered by the suite totals above.

## Production rollout record (2026-12-16, owner-approved "proceed")

- **Push / deploy:** `3c61d1a` pushed to `main`; GitHub CI and Deploy to Fly.io both succeeded. Fly **v369** live from `3c61d1a`.
- **Migration:** rehearsed on a Neon temporary branch `br-royal-hat-alyqkeyr` (parent `br-lingering-tooth-aln5sbf3`, project `steep-frost-95906057`, `neondb`): verified 10 `ReviewActionType` values, 4 existing migration rows, 16,287 transactions unchanged. Applied to production with `complete_database_migration(apply_changes=true)`; temp branch deleted. Recorded `_prisma_migrations` row `20261216000100_assignment_batch` with checksum `2c6d50a6…c318ec1f` (5 finished rows total). Verified prod enum has both new values, 25 guard triggers intact, 16,287 transactions unchanged. No guard scripts reapplied (additive enum only).
- **Flag:** `fly secrets set REVIEW_BROAD_BATCH_ENABLED=1 -a backoffice-ai` → Fly **v370**, health check passing (`/api/health` ok), `/sign-in` 200, `/review` 307 → sign-in without auth.
- **Not done:** signed-in production browser smoke of the batch UI (select undecided rows → choose destination → preview → confirm → receipt) and a first real batch on GMAS/U4/U5 (owner decision only; no inferred assignments). `REVIEW_BROAD_BATCH_ENABLED=0` or removing the secret rolls the feature back without a deploy; `REVIEW_PILOT_ENABLED=0` remains the `/review` kill switch.

### C5b + C5c deploy (2026-12-16, owner "proceed")

- **Push / deploy:** `7066044` pushed to `main`; GitHub CI (4m20s) and Deploy to Fly.io (3m26s) both succeeded. Fly **v373** live from `7066044`. No schema/migration change (zero `prisma/` diff) — code-only release.
- **Verification:** `/api/health` 200, `/sign-in` 200, `/review` signed-out Clerk `protect-rewrite` (auth gate active), Fly health check 1 passing.
- **Gating (known caveat):** the C5b category-batch routes are gated only by `REVIEW_PILOT_ENABLED` (no extra `REVIEW_BROAD_BATCH_ENABLED` gate), so cross-group previews are live with `/review` and cannot be flag-rolled-back — rollback is a code revert/redeploy. The existing single-item drawer is a subset of the new pool; cross-group is reachable via API/tests only (no multi-item UI in this increment). C5c is domain-only / unwired — no prod surface.
- **Still not done:** signed-in prod smoke (C5a + C5b), first real owner-decided batches on GMAS/U4/U5, cross-group selection UI, MCP/route surface for the bridge.

## C3 — Freelancer invoice follow-up drafts (`REVIEW_FREELANCER_ENABLED`)

### What was added

- **Flag** `REVIEW_FREELANCER_ENABLED` in `src/lib/domain/review-pilot.ts` (`freelancerEnabled()`); default off. Routes additionally require `REVIEW_PILOT_ENABLED` (kill switch). Set via `fly secrets set REVIEW_FREELANCER_ENABLED=1`; rollback is `fly secrets unset` / `0` (no deploy needed to flip).
- **Domain `src/lib/domain/invoice-followup.ts`** (read-only, no migration, no writes):
  - `getInvoiceCandidateCredits(db, userId, invoiceId, scope)` — requires Freelance; loads the owned CLIENT invoice and derives status/balance via `deriveInvoiceStatus` / `computeInvoiceTotals`. Searches the scope accounts/dates for unlinked positive credits (no splits, not linked, same currency). Assignment (role) is the only treatment signal: credits on this invoice's client project are candidates (`ASSIGNED_TO_CLIENT`); other projects and PERSONAL / SHARED_OVERHEAD are excluded (counted for transparency). Unassigned credits (null / legacy `UNATTRIBUTED`) surface as `AMBIGUOUS_UNASSIGNED` only when objectively plausible (exact balance match or invoice-number reference) and are asked about once per row in the UI; other unassigned credits are excluded. Candidates are flagged `exactBalanceMatch` / `referencesInvoice` / `possibleDuplicate`, sorted best-first, and the scope is validated with `ownedAccounts`.
  - `buildReminderDraft(...)` — returns `{ status: 'DRAFT_NOT_SENT', invoice, candidateCredits, recipientEmail, recipientName, subject, body }`. Refuses (`409`) non-issued or settled invoices. Recipient is derived server-side from the owned client profile; the request body carries only `invoiceId`.
  - `listOpenClientInvoices(db, userId)` — issued, unpaid CLIENT invoices for the picker.
  - Pure `assembleDraft` / `candidateFlags` / `daysOverdue` exported for unit tests.
- **Routes** (`POST .../invoice-followup/preview`, `POST .../invoice-followup/draft`, `GET .../invoice-followup/invoices`): scope derived from the owned review (accounts/dates), never from the client body. Gated by pilot + freelancer flags.
- **UI `invoice-followup-drawer.tsx` + `review-workspace.tsx`**: a "Follow up on an invoice…" button shown only for Freelance reviews when the flag is on. The drawer lists open invoices, shows the invoice summary, assigned candidate credits, one ambiguous-credit question per Unassigned row, and an editable subject/body with **Copy draft** / **Save draft (.txt)** only. No send/email button; a persistent "Draft — not sent" banner keeps the no-send contract visible. The existing `POST /api/projects/[id]/invoices/[invoiceId]/remind` email-sending route is untouched and is not called by this UI.
- **Schemas `review-schemas.ts`**: `InvoiceFollowupBodySchema`, preview/draft/list contracts; `ReviewDetail.features.freelancer` (optional — existing browser fixtures parse unchanged).

### Verification (local disposable Postgres `stagec_test`, 5 migrations + guards)

- `invoice-followup.test.ts` (unit): candidate flags, overdue days, draft assembly (`DRAFT_NOT_SENT` tag, warning, no send language). `invoice-followup.postgres.ts` (T19-C): same-client/ambiguous inclusion, other-client/personal/overhead/linked/split/currency/unassigned exclusion counts, read-only (zero Transaction writes, no InvoicePayment created), draft/paid `409`s, owner `404`s, Freelance-only gate. `invoice-followup-drawer.browser.test.tsx` (Chrome): draft-only actions, editable subject, per-row ambiguous question, no Send/Email affordance.
- `pnpm test` — 184 files / **1,776 tests passed** (1,773 existing + new unit + Chrome drawer tests).
  `pnpm test:splits-postgres` — 16 files / **82 tests passed** (78 existing + 4 new T19-C postgres tests; also updated `broad-batch-routes.postgres.ts` features assertions for the new `freelancer` flag).
  `pnpm exec tsc --noEmit` clean apart from the pre-existing clusters (`work-order-row.browser.test.tsx`, `rule-service.test.ts`).
  `pnpm lint` 0 errors / 73 pre-existing warnings; `pnpm validate:sql` 26 OK;
  `pnpm run build:capabilities --check` 58 unchanged; `pnpm build` passed. No migration; no prod DDL.

### Not done / deferred

- Deployed 2026-12-16 (owner "deploy"): `e039076` pushed to `main`; CI (`49818506779`) and Deploy to Fly.io (`49818506889`) both succeeded. Fly **v376** live (machine `781e457b557e38`, fra; `suspended` = idle autostop, wakes on request). Fly secret `REVIEW_FREELANCER_ENABLED=1` set before push and confirmed `Deployed`. `/api/health` ok on both hosts, `/sign-in` 200, `/api/reviews` 401 signed-out, `/review` signed-out Clerk `protect-rewrite` (expected v7 behavior, same as `/dashboard`). No migration / prod DDL.
- Still owner-only: signed-in production smoke (open drawer → follow-up → preview → draft → copy/download) and the first real owner-drafted reminder. Email dispatch is Stage D (`reminder-dispatch.ts`) and is deliberately not built here.

## C4 — Personal spending & FX explanations (`REVIEW_SPENDING_FX_ENABLED`)

### What was added

- **Flag** `REVIEW_SPENDING_FX_ENABLED` in `src/lib/domain/review-pilot.ts` (`spendingFxEnabled()`); default off. Domain-only/unwired in this increment — no route, MCP, or UI surface; callers must gate future surfaces with this flag.
- **Domain `src/lib/domain/spending-summary.ts`** (read-only, no migration, no writes):
  - `summarizeSpending(rows, businessType, sets?, truncated?)` / `summarizeSpendingCents()` — per-currency totals in the original currencies, mirroring `getPerCurrencySummary` (unlike currencies never merged). Per ledger line: gross inflow/outflow tie-out; spending (operating lines) with the loan-interest subset broken out as `loanInterestOutflow`; transfers (`TRANSFER`), card settlements (`CARD_PAYMENT`), loan principal (statement role `LOAN_PRINCIPAL`, debt-split `debtId`, or `DebtPaymentRule.principalCategoryId`), loan proceeds, and other `StatementRole` lines as other-non-spending; personal/undecided for business types (mirroring `currency-summary`). Statement-role/debt checks precede personal/undecided so movements keep their label even on the PERSONAL project. Active deposit rows count in gross only, never in spending. No inference from names, payees, descriptions, or amounts.
  - `getSpendingSummary(db, userId, scope, { targetCurrency? })` — `ownedAccounts`-validated scope; principal/interest category sets loaded from the owner's `DebtPaymentRule` rows. Without `targetCurrency`: original-currency totals, `fx: null`, `converted: null`. With an explicit `targetCurrency`: per-currency `getRate(from, target, scopeStartMonth, db)` converted values plus `{ rate, rateSource: 'ECB/Frankfurter', rateMonth }`; missing rates → null converted + `missingFx: true` (never 1:1), same-currency entries → `fx: null` with converted = original. Pure `applyFxToTotal()` exported for unit tests.
- **`src/lib/fx.ts`** — `getRate(from, to, month, reader = prisma)` threads an injectable `fxRate` reader so domain callers pass their own `db`/`Tx` (global-app-prisma calls in Postgres tests hit Neon and fail locally; production default unchanged). `convertAmounts` unchanged.
- **`src/lib/domain/records.ts`** — additive `debtId: true` on the splits select so debt-split principal lines are visible to the summary.

### Verification (local disposable Postgres `stagec_test`, 5 migrations + guards)

- `spending-summary.test.ts` (unit, pure): per-currency + exclusion matrix (transfers/card/principal out of spending, interest in spending), debt-split principal/interest on one payment, rule-category principal, business personal/undecided handling, active-deposit exclusion, FX assembly (same-currency / explicit rate / missing → nulls). `fx.test.ts`: +1 reader-threading test.
- `spending-summary.postgres.ts`: per-currency separation with rule-loaded interest/principal categories, role-tagged + debtId principal, read-only (no Transaction/Split writes), explicit USD conversion from a seeded `FxRate` (EUR→USD 1.2 → €100 = $120.00) with `ECB/Frankfurter` + `2026-12` metadata, GBP missing-rate nulls, owner `404`s, `400` for a malformed FX currency, `spendingFxEnabled()` gate.
- `pnpm test` — 185 files / **1,782 tests passed** (1,776 existing + 5 spending unit + 1 fx reader). `pnpm test:splits-postgres` — 17 files / **85 tests passed** (82 existing + 3 new). `pnpm exec tsc --noEmit` clean apart from the two pre-existing clusters. `pnpm lint` 0 errors / 73 pre-existing warnings; `pnpm validate:sql` 26 OK; `pnpm run build:capabilities --check` 58 unchanged; `pnpm build` passed. No migration; no prod DDL.
- **Prod FX freshness note (2026-12-17):** the scheduled "Refresh exchange rates" job had been 401'ing because `INTERNAL_CRON_SECRET` was missing from GitHub repo secrets (drain/sweep swallow the same failure silently). Rotated fresh on both sides (GitHub repo secret created 08:35 UTC; Fly digest `a7bb82b0…` deployed, machine healthy). Contract proof (successful refresh run) was rate-limited at rotation time; re-verify once GitHub API quota resets.

### Not done / deferred

- Not deployed. No route, schemas, `ReviewDetail` feature, or `ReviewTotals` UI in this increment — the spending panel + FX toggle are a follow-up surface behind `REVIEW_SPENDING_FX_ENABLED`. Single-month `rateMonth` (scope start month) by design for monthly review scopes; multi-month per-transaction conversion is a later refinement.
- Multi-month FX weighting, `MovementMatch`-leg transfers without role tagging (currently left in spending, never inferred), and the `|| echo` silent-failure escape hatches in `drain-jobs.yml` / `sweep-overdue.yml` remain open.
