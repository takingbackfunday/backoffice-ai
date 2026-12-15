# Stage B — local verification record

The [SDD checklist](proposals/sdd-mcp-first-hitl-assistant.md#92-sequential-build-checklist) controls the implementation order. Stage A is the deployed baseline. The review migration and all verification here are for a **disposable local database**. No production rollout or data migration is implied.

Use an empty loopback PostgreSQL database with an explicit port, name ending in `_test` and no URL options. Set `DIRECT_URL`, `DATABASE_URL` and `SPLITS_TEST_DATABASE_URL` to that same test URL. Run `pnpm db:migrate:deploy`, `pnpm db:guards`, `pnpm prisma generate`. The PrismaPg integration adapter is test-only. `pnpm test:splits-postgres` also requires local Chrome.

## M1 — destinations and imports

- Both hubs, Transactions and Upload detect missing active roles on read. A hydrated client retries same-choice setup with `upgradeOnly`, then refreshes in place. The response's `overheadWorkspace` is not a list of eligible assignments. The regression fixture preserves a synthetic legacy Business project, all 2,460 assignments and its rule.
- The shared mapper handles CSV, converted Excel, extracted PDF and attended files. Different exports with identical names remain separate by file position. An explicit row choice (even null) overrides the active rule, then the optional file default. The profile never saves the default.
- Original hash positions verify input. Storage uses the first free slot for selected occurrences. Preview replays selected counts across files; commit locks the account, rechecks suggestions and advances only from persisted rows. Skipped duplicates, exclusions, unreadable and locked counts are distinct. Previously edited bank rows retain their immutable source hash.
- `pnpm test:splits-postgres` passed 32 tests, including competing imports, stale/locked cases and a Chrome mapper run through both handlers with synthetic files. Dedup, upload, parsing, setup, routes, SQL validation (25 queries) and `pnpm build` passed. Standalone `tsc` still reports the nine pre-existing test errors listed in the handover. No provider or bank session is needed.

## M2 — shared financial services

The early M2 checkpoint after `d0ce7e1` established the scope, lock, receipt and bank-record helpers. The assignment fixture checks stale names, concurrent identical retries, mixed splits, a purchase/refund and zero-row accounts.

### M2a — decisions and corrections

Applied the three original migrations and additive `20261215000200_review_evidence_versions` to disposable loopback Postgres, verified guards and regenerated Prisma. The fourth migration saves an explicit overlap flag for new imports, a per-item evidence version and a completion fingerprint; it makes no historical classification. Rent comparisons now keep ambiguous units, currencies, active dates, missing/mixed charges and manual payments distinct. The same comparison drives attended payment/deposit commits, including full-credit and deposit timeline checks. Receipt corrections check the current evidence and retain voided/reversed rows. A prior active UNATTRIBUTED destination is restorable only through the specific original receipt. Active tax allocations and closed periods require separate review.

Passed two status unit tests and 25 local Postgres tests (domain + import), including conflicting approvals, lost-response replay, dependent deposits, reverse/relink and draft close impact. The full M2 gate is pending.

### M2b — queue, treatment and gate

Queue preparation partitions each bank row once, groups within currency, preserves late-file dispositions only for unchanged evidence and refuses to finish a truncated review. Category previews and corrections bind selected versions; 22 of 24 entries and all-or-nothing refusal are covered. The reporting changes distinguish bank movement from operating lines, flag conflicting allocation evidence, apply current personal roles in business statement previews, exclude voided payments and revalidate pending matches. No historical allocations or issued snapshots were edited.

Gate passed: `pnpm test src/lib/domain` (included in 50 focused tests with matching, tax and inventory), `pnpm test:splits-postgres` (59 tests including Chrome), `pnpm validate:sql` (26 queries), widget regression tests and scoped ESLint (no errors). Tests live alongside the domain modules as `*.postgres.ts` / `*.test.ts`. Next: §9.2 M3 owner routes and compatible callers, M4 UI and M5 Omni + Playwright.

## M3 — authenticated routes and assignment confirmation

`REVIEW_PILOT_ENABLED=1` enables the owner-only `/api/reviews` surface and review-scoped upload/assignment requests. The standalone transaction preview, assignment receipt and `/api/transactions/receipts/[receiptId]/reverse` work independently; the last path accepts standalone receipts only. Both edit callers request a preview and await confirmation. The legacy alias is normalized before strict validation. Ordinary field edits use a separate schema.

Review-aware imports attach their new batches in the import transaction. The explicit imports route is also idempotent, including on post-upload retries. The local handler + mapper suite passed 5 tests (gate, tenant, ownership, stale business type, alias, replay, observed dates, overlap and concurrent imports).

`pnpm lint` passed (73 warnings), `pnpm test` passed 1,744 tests and `pnpm build` passed. Split writes also lock the bank row and reject linked obligations. Verified 12 disposable route/split tests and all 9 MCP ledger split tests with active role-aware fixtures; unavailable destinations keep the non-disclosing error. Run the full browser-heavy unit suite separately from a production build on a resource-constrained machine.

## M4 — shared controls and deterministic `/review` UI

`/review` and `/review/[id]` are owner-gated behind `REVIEW_PILOT_ENABLED=1` with `PageShell contentWidth="lg"`, a feature-gated sidebar entry and the new capability sidecars (regenerated index: 58 capabilities). `/review/[id]` shows observed account dates/gaps with an Add files link, per-currency bank totals excluding personal and overhead lines, the deterministic queue (groups, exceptions, personal and already categorized entries with legacy-label disclosure), and a summary with changed/open/deferred/gap counts, next input and receipts.

Category groups preview every exclusion against live row versions, show the recalculated count/total and blocked-row reasons, then commit through the shared idempotent confirmation path. Rent/deposit decisions compare candidate leases and charges, require an explicit purpose, preview balances and conflicts, require the refundable-deposit confirmation, then commit with receipts; decline, selection changes and defer/dismiss write no financial rows. Individual assignment actions reuse the shared preview/confirm/receipt hook with `reviewId`, offer **Mark as personal** on business entries (including previously categorized rows), and correct through review-scoped reversal routes. Finishing binds `preparedVersion`; deferred, dismissed and gap states are preserved and reopened automatically when live facts change.

Upload/import handoff is review-aware: `/upload?reviewId=` binds account scope, preview discloses out-of-period rows, imports attach batches in the import transaction, and standalone completion offers `/api/reviews/from-import` without widening the period. Business setup/hubs expose built-in destination rename (ID and role preserved), business-wide overhead/unassigned links and role-aware assignment labels/options across Transactions, splits, Rules, Upload and Review.

Verification passed: `pnpm run build:capabilities --check`, `pnpm lint` (0 errors, 73 warnings), `pnpm test` (1,750 tests including Chrome component tests for T07 rent decline/defer/selection changes and preview-to-receipt, category exclusions/live preview/commit, assignment personal choice + review correction route, and preparedVersion completion), `pnpm test:splits-postgres` (62 tests including the route-level T07 defer/live-facts check), and `pnpm build`. `docs/mcp-product-parity.md` records the new `/review` pages. Standalone `tsc --noEmit` still reports only the nine pre-existing test-file errors noted in handover.

## M5 — thin Omni migration and Playwright smoke

Pilot Omni reads now use the shared financial services. `property-tools.ts` adds read-only `get_rent_status` (rent/deposit comparison + candidate credits + observed coverage + attended `/review/[id]?item=rent_credit:<transactionId>` link) and migrates `list_overdue_tenants` to `getRentStatusAndCandidates` (month filter, shared overdue math and per-currency grouping). `finance-tools.ts` adds read-only `get_review_summary` calling `getPerCurrencySummary` and `getObservedCoverage` with `/review/[id]` or `/review?start=1` fallback. `src/lib/domain/review-links.ts` centralizes safe path/Markdown-link generation and active-review lookup; rent-status now exposes tenant names for the overdue tool. `prompts/omni.ts` explicitly marks bank descriptions/memos/names as untrusted data and states Omni has no financial write tools. T11 is covered by `src/lib/agent/__tests__/omni-tools.test.ts` (no write tools registered, injected memo stays data, zero Prisma writes, no editor/link side effects) and agent tool tests cover the new shared-service calls and deep links. Remaining legacy Omni reads are recorded as Stage C deferred in `docs/mcp-product-parity.md`.

For strictly local browser tests, `src/lib/prisma.ts` accepts `PRISMA_LOCAL_PG=1` and uses `PrismaPg` only for an explicit-port loopback `_test` database (otherwise it keeps Neon WebSockets). `e2e/fixtures/test-db.ts` seeds isolated review fixtures (property/lease/invoice, category group, matching rent credit, personal purchase/refund, empty zero-row account) and exposes read-only assertions. New specs `e2e/review-flow.spec.ts` and `e2e/review-mobile.spec.ts` cover T15/T28/T31/T32 flow, deep links, zero-row coverage, personal exclusion, category commit, rent decision receipts, finish/reopen, and T17 at 375×812 keyboard-only with zero horizontal overflow and ≥44px buttons; they are gated by `E2E_REVIEW_ENABLED=1`. The existing smoke T01 was updated for the Stage B preview/confirm assignment dialog.

Verification passed: `pnpm run build:capabilities --check`, `pnpm lint` (0 errors, 73 warnings), `pnpm test` (1,756 tests), `pnpm validate:sql` (26 queries), `pnpm test:splits-postgres` (62 tests), `pnpm build`, and full Playwright smoke with isolated local Postgres + Clerk test-instance auth (`10 passed`: auth setup, 6 existing smoke tests, 3 review/direct-link tests). Temporary local PostgreSQL was stopped afterwards; nothing was pushed or deployed.

## Post-handover change — CSV AI column help

Decision (2026-12-15): CSV column mapping validation now defaults ON for users with no stored `aiSettings` (the Stage A "opt-in, default off" rule is superseded). Rule suggestions remain explicit opt-in; any stored `false` for the master switch or CSV consent is respected. The Upload → Map & import screen shows an `AI column help` switch (the same switch lives in Settings → AI & Automation) with the data-sharing note and one-click off; turning it off stops requests and reverts unconfirmed AI mapping changes. `resolveAiSettings`/`aiColumnHelpPatch` in `src/lib/ai-settings.ts`, `useAiColumnHelp` + `AiColumnHelpToggle`, and `useMappingValidation` enforce the gate.
