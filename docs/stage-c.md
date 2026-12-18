# Stage C — verification and rollout record

The [Stage C SDD](proposals/sdd-stage-c-extensions.md) defines seven independent workstreams (C1–C7), each behind its own feature flag. This record covers **C5a**, **C5b + C5c** (both deployed; rollout records below), **C3** (implemented + verified locally; deployed 2026-12-16, Fly v376), **C4** (route + spending panel, implemented + verified locally; deployed 2026-12-17, Fly v379, flag on), and **C2** (implemented + verified locally; C2/C1 feature code not deployed, prod DDL for migrations 6 & 7 applied 2026-12-18 — see below; owner-confirmed dropped 2026-12-17, 4 tiers ship in v1).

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

- C5b/C5c below: built + verified locally, not deployed. C1, C6, C7 remain unbuilt. C3/C4 shipped locally (below).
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

Owner decisions (2026-12-17): surface = C4 route + spending panel in /review (no migration); one monthly rate (scope start month) applies to all months with rate-month/source labelled; dropdown = USD/EUR/GBP only; all business types; truncated = advisory banner (does not block Finish); REST POST only, no MCP/CSV in v1; fix drain/sweep `|| echo` silent failures; FX proof re-run required before flag flip; push+deploy+flag after proof.

### What was added

- **Flag** `REVIEW_SPENDING_FX_ENABLED` in `src/lib/domain/review-pilot.ts` (`spendingFxEnabled()`); default off, requires `REVIEW_PILOT_ENABLED` (kill switch).
- **Route** `POST /api/reviews/[id]/spending/preview` (`spending/preview/route.ts` via `reviewAction`, gated pilot **+** spending flag): scope server-derived via `reviewScope()`, body carries only optional `targetCurrency`. `SpendingPreviewBodySchema` (`review-schemas.ts`, strict, nullable 3-letter) + `SpendingSummarySchema`/`SpendingTotalSchema` wire contracts + `ReviewDetail.features.spendingFx` (optional, existing fixtures parse unchanged). `review-service.ts` emits `features.spendingFx`.
- **UI** `SpendingFxPanel` (`src/components/review/spending-fx-panel.tsx`) + `useSpendingFx` hook (`hooks/use-spending-fx.ts`), mounted after `ReviewTotals` when `features.spendingFx` is true (all business types): default per-currency original-currency table (spending in/out, transfers, card settlements, loan principal, loan interest subset, loan proceeds, other non-spending, personal/overhead, undecided when >0); explicit `<select>` *"Convert to (optional)"* over USD/EUR/GBP; converted column only when a target is chosen; missing rates render `—` + banner (never 1:1, never a cross-currency grand total); truncated mirrors `ReviewTotals` copy (`role="alert"`); one-rate-for-all-months + `MovementMatch` disclosure shown with rate provenance.
- **Domain `src/lib/domain/spending-summary.ts`** (read-only, no migration, no writes): as in the domain-only increment (per-currency totals, statement-role/debt precedence, interest as spending, deposits in gross only, explicit FX only, missing rate → nulls). FX cents conversion now uses `decimal.js` via `money()` (`money(cents).times(rate).round()`) with bucket-level rounding pinned by tests.
- **`src/lib/fx.ts`** / **`src/lib/domain/records.ts`**: injectable `fxRate` reader + additive `debtId: true` on the splits select (domain-only increment, unchanged).
- **Cron fix (org P0):** `.github/workflows/drain-jobs.yml` + `sweep-overdue.yml` no longer swallow failures with `|| echo`; both now use the strict `refresh-fx.yml` pattern (`set -o pipefail` + `curl --fail-with-body` + `jq -e`), so a non-200 fails the workflow red.

### Verification (local disposable Postgres `stagec_test`, 5 migrations + guards)

- `spending-summary.test.ts` (unit, pure): per-currency + exclusion matrix (transfers/card/principal out of spending, interest in spending), debt-split principal/interest on one payment, rule-category principal, business personal/undecided handling, active-deposit exclusion, FX assembly (same-currency / explicit rate / missing → nulls). `fx.test.ts`: +1 reader-threading test.
- `spending-summary.postgres.ts`: per-currency separation with rule-loaded interest/principal categories, role-tagged + debtId principal, read-only (no Transaction/Split writes), explicit USD conversion from a seeded `FxRate` (EUR→USD 1.2 → €100 = $120.00) with `ECB/Frankfurter` + `2026-12` metadata, GBP missing-rate nulls, owner `404`s, `400` for a malformed FX currency, `spendingFxEnabled()` gate.
- `pnpm test` — 186 files / **1,783 tests passed** (1,782 existing + 1 spending panel Chrome). `pnpm test:splits-postgres` — 18 files / **86 tests passed** (85 existing + 1 `spending-routes.postgres.ts`: flag-off 404, owner scoping, tenant 403, 400 bad currency, FX metadata, read-only; `broad-batch-routes.postgres.ts` features assertions updated for `spendingFx`). `spending-fx-panel.browser.test.tsx`: default original currencies (no converted merge), USD explicit conversion, GBP missing-rate dashes. `pnpm exec tsc --noEmit` clean apart from the two pre-existing clusters. `pnpm lint` 0 errors / 73 pre-existing warnings; `pnpm validate:sql` 26 OK; `pnpm run build:capabilities --check` 58 unchanged; `pnpm build` passed. No migration; no prod DDL.
- **Prod FX freshness note (2026-12-17):** the scheduled "Refresh exchange rates" job had been 401'ing because `INTERNAL_CRON_SECRET` was missing from GitHub repo secrets (drain/sweep swallowed the same failure silently). Rotated fresh on both sides (GitHub repo secret created 08:35 UTC; Fly digest `a7bb82b0…` deployed, machine healthy). Contract proof succeeded 2026-12-17 via workflow dispatch run `50079408309` (refresh job 10s, green).

### Not done / deferred

- Deployed 2026-12-17 (owner "go"): `3a8ba94` pushed to `main`. Deploy to Fly.io (`50079560329`) succeeded; Fly **v378** live from `3a8ba94`. First CI run failed on a flaky `ledger-change-sets` concurrency race (`503` busy vs expected `409`); `gh run rerun --failed` went green, confirming the flake (local `test:splits-postgres` 86/86 also passed). Fly secret `REVIEW_SPENDING_FX_ENABLED=1` set after proof; machine **v379** (rolling update, 1 passing check), `/api/health` ok, `/sign-in` 200, `/api/reviews` 401 signed-out, `/review` signed-out Clerk `protect-rewrite` (expected v7). No migration / prod DDL.
- Still owner-only: signed-in production browser smoke (open /review → panel → convert → missing-FX banner) and prior C3/C5 owner smokes. Single-month `rateMonth` (scope start month) by design with panel disclosure; per-month conversion remains a later refinement.
- `MovementMatch`-leg transfers without role tagging (currently left in spending, never inferred; panel discloses). C1/C6/C7 remain unbuilt; Stage D scrapped.

## C2 — 4-tier statement-interval coverage (HA-F8 full) (`STATEMENT_INTERVAL_COVERAGE_ENABLED`)

### What was added

- **Flag** `STATEMENT_INTERVAL_COVERAGE_ENABLED` in `src/lib/domain/review-pilot.ts` (`statementIntervalCoverageEnabled()`); default off. Flag off = Stage B observed-only rows, no tier fields, and zero reads/writes against the new table (prod-safe until the migration is approved).
- **Migration `20261217000100_statement_interval_coverage`** — additive `ImportStatementHeader` only (one row per `ImportBatch`, unique `importBatchId`, `ON DELETE CASCADE`, index `(accountId, periodStart)`). Rehearsed on disposable `stagec_test`, then **applied to production on 2026-12-18** (migrations 6 & 7 finished at `2026-12-18 08:25:04.541689 UTC`; `_prisma_migrations` rows recorded, checksum `3e31dd6d90ac2c30495eebf6edcbe7a816ae78ebbec520f553e71b930202f05d`). The C1 migration `20261217000200_proactive_monitors` (checksum `8746a157a464f51e157bd57153cba017c28bc3a128490b05fc0fb6d97d03b809`) was applied to production at the same timestamp. This record concerns schema application only — C2/C1 feature code remains undeployed on the `fix/v384-evidence-and-monitors` branch; `OwnerCoverageConfirmation` was removed before application and was never in prod (see below). The migration intentionally excludes the C1 `ProactiveMonitor`/`MonitorFinding` blocks that also sit in `prisma/schema.prisma` from another workstream — those are now covered by C1 migration `20261217000200_proactive_monitors`. **Owner-confirmed dropped from v1 per owner decision 2026-12-17 (see below).**
- **Domain `src/lib/domain/observed-coverage.ts`** — exports `CoverageTier` (`observed` / `source-declared` / `reconciled` / `mismatched`) and the `AccountObservedCoverage` interface; `getObservedCoverage` additionally resolves `statementIntervalTier`, `statementInterval` (tier / interval / source) and `statementIntervalUnknown` when the flag is on. Pure `resolveCoverageTier(scope, evidence)` + `scopeMonths` + `tierNote` exported for unit tests. Precedence (strongest first): **mismatched** (any overlapping `StatementPeriod` month `MISMATCHED`) > **reconciled** (every overlapping scope month has a `RECONCILED` or `OWNER_ATTESTED` `StatementPeriod` via the user's `TaxClose`) > **source-declared** (an `ImportStatementHeader` interval covers the scope) > **observed** (fallback; `unknown = true` when no dated header overlaps). A mismatch is a hard negative — never masked by a header. Partial (overlapping but non-covering) headers are surfaced as evidence without upgrading the tier. Statement evidence is resolved per account with owner-scoped queries (`ImportBatch` → `Account.userId`, `StatementPeriod.userId` + `close.userId`). Owner-confirmed dropped from v1 per owner decision 2026-12-17; the `reconciled` tier covers genuine `TaxClose` `OWNER_ATTESTED` attestation.
- **Header evidence extraction (pure, never inferred from transaction rows)** — `findStatementPeriod(preamble)` in `src/lib/csv-structure.ts` reads explicit "Beginning/Ending balance as of <date>" labels + balances from the statement preamble (Chase/BofA style); a period is returned only when both dates are present and in order — single-sided or out-of-order labels yield `{}`. `processCSV` now also returns a serializable `statementHeader` draft (period, opening/closing balances, `findStatementTotals` `{credits, debits}`, `hasDeclaredValues`). N26/German preambles without as-of labels yield an all-null draft; transaction dates never become a period.
- **Domain `src/lib/domain/statement-header.ts`** — `draftToHeaderData` (pure validation: `YYYY-MM-DD`, ordered period, bounded amounts via `decimal.js`, totals-only/dateless drafts persist nothing), `persistStatementHeader` (flag-gated upsert by `importBatchId`, account currency server-side, `source` from the import profile with `excel` → `xlsx`; malformed drafts fail closed `400`), `headerSourceFromProfile`, and the zod `StatementHeaderInputSchema`.
- **Routes** — `POST /api/upload` surfaces the per-file `statementHeader` draft in `perFile` (flag on only); `POST /api/transactions/import` accepts an optional per-file `statementHeader` and persists it atomically with the batch (flag on only; legacy `filename`+`rows` shape unchanged, unknown). No new routes; `getObservedCoverage` callers (`review-service`, `rent-status`, `finance-tools`) are backward-compatible.
- **Schemas `review-schemas.ts`** — `ReviewDetailSchema` coverage gains optional `statementIntervalTier` / `statementInterval` / `statementIntervalUnknown` (existing fixtures parse unchanged).
- **UI `review-coverage-card.tsx`** — when tier fields are present, renders the tier note (source-declared / reconciled / mismatched as `role="alert"`, plus an "unknown — observed only" line when no dated header overlaps). A trailing-gap warning is absorbed (hidden) only when the tier is upgraded; the zero-rows warning always stays. Flag off renders the Stage B card unchanged.

### Verification (local disposable Postgres `stagec_test` on 56849)

- `observed-coverage.test.ts` (unit, pure): per-tier resolution, full-cover rule, precedence (mismatch never masked; reconciled > source-declared), partial-header evidence without upgrade, missing-header unknown, `tierNote` copy, `draftToHeaderData` validation/persists-nothing, `headerSourceFromProfile`. Plus new `findStatementPeriod` cases in `csv-structure.test.ts` (Chase as-of dates; N26 preamble → `{}` never inferred) and `statementHeader` draft cases in `csv-processor.test.ts` (Chase/L totals/no-period).
- `observed-coverage.postgres.ts`: flag-off Stage B parity (no tier fields), each tier against real rows (observed+unknown → source-declared with absorbed trailing gap → reconciled → mismatched), partial-header observed+`unknown=false`, foreign owner evidence never upgrades, read-only (counts unchanged), `persistStatementHeader` upsert idempotency + dateless-persists-nothing + malformed `400` + flag-off zero writes.
- Results (2026-12-17, disposable `stagec_test` on 56849): `pnpm test` — 187 files / **1,804 tests passed**. `pnpm test:splits-postgres` — 19 files / **91 tests passed** (86 existing + 5 new C2 postgres tests). `pnpm exec tsc --noEmit` clean apart from the pre-existing clusters (`work-order-row.browser.test.tsx`, `rule-service.test.ts`; no C2-file errors). `pnpm lint` — 0 errors / 73 pre-existing warnings. `pnpm validate:sql` — 26 raw queries OK. `pnpm build` passed.
- DROP re-verification (2026-12-17, fresh `stagec_drop_test` on 56849 — original `stagec_test` already has the stale `OwnerCoverageConfirmation` table so a fresh DB was created instead of reusing it): `pnpm test` — 194 files / **1,829 tests passed** (1,831 prior + C6, minus 2 removed owner-confirmed unit tests); `pnpm test:splits-postgres` (`DIRECT_URL` + `SPLITS_TEST_DATABASE_URL` both = fresh DB) — **20 files / 94 tests passed**; `pnpm validate:sql` — 26 OK; `pnpm lint` — 0 errors / 76 warnings; `pnpm build` passed; `prisma migrate diff` on fresh DB = `empty migration` (zero drift). Against retained `stagec_test` the diff correctly shows `DROP TABLE "OwnerCoverageConfirmation"`, confirming the stale table must be dropped manually there.
- **Migration rehearsal proof:** fresh `stagec_test` → `prisma migrate deploy` applied all 7 migrations (baseline + 6, including `20261217000100_statement_interval_coverage` with `ImportStatementHeader` only and `20261217000200_proactive_monitors` for C1) cleanly, then `pnpm db:guards` (25 triggers). `prisma migrate diff --from-config-datasource --to-schema` shows **zero residual drift for C2** (and C1 now migrated, so no remaining schedule drift) after dropping `OwnerCoverageConfirmation`.
- Browser note: an early `review-coverage-card.tsx` draft imported `tierNote` from `observed-coverage.ts`, which pulled `node:crypto` (via `scope.ts`) into the browser bundle and broke 2 Chrome tests. Fixed by moving the tier vocabulary + copy to the pure `src/lib/domain/coverage-tier.ts`; the card imports from there (no node built-ins, no I/O).

### Owner decision — owner-confirmed DROPPED (2026-12-17)

- **Decision (2026-12-17): DROP the `owner-confirmed` tier from C2 v1.** The model `OwnerCoverageConfirmation`, its `CREATE TABLE`/indexes in migration `20261217000100_statement_interval_coverage`, the `ownerCoverageConfirmation` read in `src/lib/domain/observed-coverage.ts`, and the tier from `CoverageTier` / `review-schemas` / `mcp/output-schemas` / card copy are removed. Four tiers ship in v1 (`observed`, `source-declared`, `reconciled`, `mismatched`). The `reconciled` tier keeps covering genuine `TaxClose` attestation either way (`StatementPeriod` `OWNER_ATTESTED` reads as `reconciled`).
- **Where it lives now:** `OwnerCoverageConfirmation` exists only in git history / local stash, never in prod — no prod DDL for that table was ever applied (migration 6 was applied without it on 2026-12-18), no capture UI/route existed (rows could only be seeded directly). Fresh disposable DBs no longer create the table; existing disposable `stagec_test` rows must be dropped manually before re-running the postgres suite (DROP re-verification above used a fresh `stagec_drop_test` instead).
- **Future re-add:** possible as a new migration + new code (the `owner-confirmation` source and its copy can be reintroduced if the owner later wants a lightweight "I've seen the full file" gesture outside `TaxClose`).

## C6 — Goal-led onboarding, rich chat cards & global IA (`GLOBAL_IA_V2_ENABLED`)

### What was added (local only — no push, no prod flag flip)

- **Flag** `GLOBAL_IA_V2_ENABLED` in `src/lib/domain/review-pilot.ts` (`globalIaV2Enabled()`); default off. Flag off renders Stage B nav unchanged, `/activity` + `/api/activity` 404 (via `authedRoute`/`notFound()`).
- **Goal-led onboarding (`HA-C5`)** — `src/lib/onboarding/goals.ts` (pure) + `src/components/onboarding/goal-picker.tsx`, wired into `BusinessTypePicker` as a step *after* business-type setup, before the overhead explainer/redirect. Goals per saved type: *Check rent* (Property → `/review?start=1`), *Follow up on an invoice* (Freelance → `/studio`), *Understand spending* (Personal → `/review?start=1`), plus *Prepare taxes* (all → `/tax`). Picking a goal persists only `UserPreference.data.onboardingGoal` via `POST /api/preferences` (validated against the known ids); it never re-runs setup, never reseeds categories, and never moves rules/assignments/`onboardingStep`. No new `/onboarding` route; the `/categories` → `/dashboard` redirect flow is untouched. Preferences `GET`/`POST` also serve/validate the new key.
- **Rich chat cards (`HA-U7`)** — `src/lib/chat/review-card.ts` (strict zod validator + extractor + href rebuild via `reviewPath`, pure, browser-safe) + `src/components/chat/review-card-renderer.tsx` (read-only `article` preview + `Open in Review` deep link `/review/[id]?item=…`). Omni side: `get_review_summary` / `get_rent_status` tool results are parsed and, when they carry a `/review` link, emitted as a new SSE `review-card` event (`types.ts` + `omni-tools.ts` + `omni-agent.ts` + `api/agent/omni/route.ts`). `AgentQA` stores cards per message; live cards render degraded (text + link, no facts/chrome) until `done`, so an interrupted stream degrades cleanly (T23). No voice input (Stage D ban).
- **Global IA (`HA-U8`)** — sidebar top-level groups `Review | My finances | Activity` when the flag is on (same `NavLink`/`AccordionToggle` primitives, collapsed mode, active states, `aria-expanded`, `aria-label` preserved). `My finances` flattens the existing Finance/More/Import/Projects destinations; `Activity` links the new `/activity` page. Page: `src/app/activity/page.tsx` (`PageShell contentWidth="lg"`, breadcrumb, Clerk/tenant/business-type guards like `/review`) + `page.capabilities.ts` + feed `src/components/activity/activity-feed.tsx`. Feed domain `src/lib/domain/activity.ts` (`listActivity`, pure `mergeActivity`): owner-scoped `ReviewReceipt` + `MonitorFinding`, newest-first, limit 50, read-only, no inference. Route `GET /api/activity` gated by the flag. Parity inventory updated (`docs/mcp-product-parity.md` Statement-intake row gains `/activity`, feed app-only/no MCP tool) so `finance.test.ts` coverage inventory stays green.
- **WCAG 2.2 AA (`HA-U5`)** — `ChatOverlay` focus trap + `aria-modal`/`aria-labelledby` + focus return + 44px trigger/close; `AgentQA` ≥14px text, input `aria-label`, `aria-live` status, `role="alert"` errors, 44px controls. Audit + owner steps in `docs/archive/wcag-c6-audit.md`. Sidebar 12px topic: documented as non-issue for C6 (dedicated pass).
- **No migration, no raw SQL** — all reads are Prisma queries; `pnpm validate:sql` not needed.

### Verification (local, 2026-12-17)

- New tests: `goals.test.ts` (T25 goal half: per-type goals, hrefs, id validation), `review-card.test.ts` (T23: validate/rebuild, extractor ignores names/amounts, rejects injection/external links), `activity.test.ts` (merge ordering, dismissed kept, tie-break, receipt `reviewId` preserved for the T25 bridge), `review-card-renderer.test.tsx` (T23 markup: complete vs degraded, invalid renders nothing), `goal-picker.test.tsx` (T25 markup per type + preserve note + 44px/aria). `tax-close-bridge.test.ts` already covers the bridge half of T25.
- `pnpm test` — 194 files / **1,831 tests passed** (includes the parity-inventory fix for the new `/activity` page). `pnpm exec tsc --noEmit` clean apart from the two pre-existing clusters (3× `work-order-row.browser.test.tsx`, 1× `rule-service.test.ts`). `pnpm lint` — 0 errors / 76 pre-existing warnings. `pnpm run build:capabilities --check` — 59 capabilities (58 + `/activity`). `pnpm build` passed (`/activity`, `/api/activity` present).
- **320px / 200%-zoom proof (real Chrome, components bundled directly):** 320×568 → `scrollWidth 320 = innerWidth`, zero sub-44px targets, zero page errors; 640 CSS px (200% zoom equivalent) → same. Screenshots: `/private/var/folders/bl/7fb4z4y51m562v007t57749r0000gn/T/opencode/c6-320px.png` and `…/c6-zoom200.png` (proof script is throwaway, not committed).

### Not done / deferred / owner-only

- No push, no deploy, no `GLOBAL_IA_V2_ENABLED` flip (local dev only per task). Signed-in browser eyeball at 320px/200% with a Clerk session, screen-reader pass, and first real goal pick remain owner-only.
- Chat rich cards only fire for `get_review_summary` / `get_rent_status` tool results (the only tools carrying `/review` links); other tools emit no cards. Card title/summary use only explicit `period`/`periodMonth`/`status` fields — intentionally fact-free otherwise (no invented amounts).
- `AgentQA` is 398 lines (cap 400); sidebar 378 lines. Neither exceeds the component cap.
