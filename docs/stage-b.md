# Stage B — local verification record

The [SDD checklist](proposals/sdd-mcp-first-hitl-assistant.md#92-sequential-build-checklist) controls the implementation order. Stage A is the deployed baseline. The review migration and all verification here are for a **disposable local database**. No production rollout or data migration is implied.

Use an empty loopback PostgreSQL database with an explicit port, name ending in `_test` and no URL options. Set `DIRECT_URL`, `DATABASE_URL` and `SPLITS_TEST_DATABASE_URL` to that same test URL. Run `pnpm db:migrate:deploy`, `pnpm db:guards`, `pnpm prisma generate`. The PrismaPg integration adapter is test-only. `pnpm test:splits-postgres` also requires local Chrome.

## M1 — destinations and imports

- Both hubs, Transactions and Upload detect missing active roles on read. A hydrated client retries same-choice setup with `upgradeOnly`, then refreshes in place. The response's `overheadWorkspace` is not a list of eligible assignments. The regression fixture preserves a synthetic legacy Business project, all 2,460 assignments and its rule.
- The shared mapper handles CSV, converted Excel, extracted PDF and attended files. Different exports with identical names remain separate by file position. An explicit row choice (even null) overrides the active rule, then the optional file default. The profile never saves the default.
- Original hash positions verify input. Storage uses the first free slot for selected occurrences. Preview replays selected counts across files; commit locks the account, rechecks suggestions and advances only from persisted rows. Skipped duplicates, exclusions, unreadable and locked counts are distinct. Previously edited bank rows retain their immutable source hash.
- `pnpm test:splits-postgres` passed 32 tests, including competing imports, stale/locked cases and a Chrome mapper run through both handlers with synthetic files. Dedup, upload, parsing, setup, routes, SQL validation (25 queries) and `pnpm build` passed. Standalone `tsc` still reports the nine pre-existing test errors listed in the handover. No provider or bank session is needed.

## M2 — partial checkpoint, not gated

Start here after `d0ce7e1` (M1). `src/lib/domain/` now contains request schemas, errors, scope/row locks, receipt transaction helper, bank-row reads, coverage, currency summaries, assignment preview/commit and a reversal helper, and initial rent status/candidate reads. These are not wired into the live UI. The assignment fixture checks stale name, concurrent identical retries, mixed splits, a purchase/refund and zero-row accounts. Focused checks: 8 local Postgres tests (assignment + existing cash-row guards), 22 inventory/deposit/property tests, 26 SQL queries validated. Rent status and reversal are not yet exercised. No M2 gate or full suite claimed.

### M2a — decisions and corrections

Applied the three original migrations and additive `20261215000200_review_evidence_versions` to disposable loopback Postgres, verified guards and regenerated Prisma. The fourth migration saves an explicit overlap flag for new imports, a per-item evidence version and a completion fingerprint; it makes no historical classification. Rent comparisons now keep ambiguous units, currencies, active dates, missing/mixed charges and manual payments distinct. The same comparison drives attended payment/deposit commits, including full-credit and deposit timeline checks. Receipt corrections check the current evidence and retain voided/reversed rows. A prior active UNATTRIBUTED destination is restorable only through the specific original receipt. Active tax allocations and closed periods require separate review.

Passed two status unit tests and 25 local Postgres tests (domain + import), including conflicting approvals, lost-response replay, dependent deposits, reverse/relink and draft close impact. The full M2 gate is pending.

Next, follow [§9.2](proposals/sdd-mcp-first-hitl-assistant.md#92-sequential-build-checklist) M2:

1. Audit `PERSONAL` exclusion, dependent writers and legacy allocations with the existing statement, tax and widget code.
2. Implement grouping, category batches with exclusions, review lifecycle, late-file handling, scope validation and durable dispositions. The initial schemas add a preview fingerprint for category/rent and reserve RESOLVED for successful writes. Finish response contracts and align the SDD. Revisit conservative draft allocation blocking and reversal eligibility.
3. Add §8.1 domain unit tests and `*.postgres.ts` fixtures (auto-included in `pnpm test:splits-postgres`). Run `pnpm test src/lib/domain`, the disposable suite and `pnpm validate:sql` **before** M3. M3 routes + compatible callers, M4 shared controls and gated Review UI, M5 Omni + Playwright remain. Keep the pilot off by default.
