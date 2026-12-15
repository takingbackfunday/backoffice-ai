# Handover — Stage B assignments, 2026-12-15

**Resume Milestone 1 locally.** On `main`, inspect `git status -sb` and `git log -4 --oneline` first. The owner agreed to role-based Business overhead and Personal destinations. The latest request is to document and hand off. No Stage B push, production migration, deploy, account cleanup or historical reclassification is authorized.

## Baseline

| Version | State |
|---|---|
| `dfc9e13` | Last production web release recorded here: Fly `v367`, Stage A + scheduled FX refresh. [CI](https://github.com/takingbackfunday/backoffice-ai/actions/runs/49422594525) and [deploy](https://github.com/takingbackfunday/backoffice-ai/actions/runs/49422594443) passed. Public health and signed-out browser redirect checked. Authenticated post-deploy workflows were not verified. |
| `9d2c71e` | Local business-aware labels in Transactions, splits, Rules, Pivot, creation and copy. No global Prisma rename. |
| `3e1c36d` | Local, partial Stage B M1: review schema, role-based setup and assignment guards, manual create/edit aliases, upload preview overrides and overlapping-statement reconciliation. **Not release-ready.** |

Read [PRD Rev 6](../proposals/prd-mcp-first-hitl-assistant.md), [assignment UX and ASCII sketches](../proposals/assignment-experience.md), then [SDD §§3.7, 4 and 9.2](../proposals/sdd-mcp-first-hitl-assistant.md#92-sequential-build-checklist). The original five milestones are authoritative. The sketches describe the target; the full `/review` route, review services and receipt flows do not exist yet.

## Next actions in order

### 1. Finish the existing-owner upgrade (M1)

`setupBusinessType` now provisions missing active destinations for new, resolving and same-choice business owners in a serializable transaction. Already-onboarded owners do not automatically revisit it. `src/app/{studio,portfolio}/page.tsx` still reads `isDefault`, and `src/components/{studio/studio-client,portfolio/portfolio-client}.tsx` still POST `OTHER / isDefault` to the generic projects endpoint, which rejects this.

- Use `missingBuiltIns` and the saved business type. Reuse the authenticated `POST /api/setup/business-type` with that same choice. Refresh the destinations in place, without following the onboarding redirect. `overheadWorkspace` reports only newly created overhead, so a null result does not mean setup failed.
- Cover owners entering through Transactions or Upload as well as the hubs. Show failures and support a retry. Do not write during GET. Keep historical IDs, names, categories and rules. If multiple active entries have one role, let the owner choose.
- Verify a previously typed owner who skips onboarding, concurrent retries, archived entries, and a Personal account that gets neither built-in.

### 2. Close import gaps (M1)

`src/lib/dedup.ts`, `/api/upload`, `use-import-preview.ts`, `use-import-submit.ts` and `/api/transactions/import` preserve file order, check duplicates inside an account lock, distinguish omission from explicit clear and recheck active rules.

- The optional file default in the sketch is **not implemented**. Precedence: explicit row choice (including clear) → validated rule destination → file default → unassigned.
- Add a real disposable-Postgres concurrent import test and browser coverage for identical filenames, manual overrides, explicit clear, duplicates and ambiguous repeats. Check previously edited bank rows, stale suggestions and locked rows.
- Test one stored occurrence plus two possible repeats. Skip the first, include the second, then re-import. Check for holes in occurrence numbering and verify that preview, inserted rows and counts agree across files. Preview currently remembers every candidate that is not already a duplicate; commit remembers attempted inserts even when `skipDuplicates` inserts fewer.
- Verify CSV, Excel, PDF and the attended download’s shared mapper. No independent worker writer was found. Review-ID linkage and out-of-period warnings are later route work. No bank session or worker deployment is needed.

### 3. Rerun the M1 gate, then follow §9.2

Implement shared domain services, versions, close-impact validation, reversible receipts, routes, the gated Review screen and Omni parity in milestone order. Keep legacy `workspaceId` support while migrating callers; do not require new tokens before they can submit them. Bulk assignment and advanced allocation views remain later work.

- **Financial treatment:** `studio-kpis.ts` now filters standard operating profiles. Audit remaining counts, auxiliary queries, linked-row paths and matching. Personal exclusions are incomplete across reports. Validate by line, including refunds and mixed splits; bank totals must stay intact.
- **UI:** Upload uses grouped native `AssignmentOptions`. Transactions, splits and Rules still have separate selectors that can list ineligible choices. Reuse the eligibility helper, keep history filterable, support named legacy destinations and show clear errors. Surface the server-side `projectId=unassigned` filter. Finish the shared picker, business-wide hub sections and rename-only Settings UI.

### Critical regression fixture

Use synthetic local data. A property-typed record named “Business” can be `UNATTRIBUTED` while a different `OTHER` record is `SHARED_OVERHEAD` and another `PROPERTY` record is `PERSONAL`. Reuse the latter two; show the first as undecided. Only `STANDARD` activities count as properties or clients. No inference from names, balances or `isDefault`. See `src/lib/setup/business-type.postgres.ts`.

## Verification at the checkpoint

- Applied all three tracked migrations and `pnpm db:guards` **only to disposable loopback PostgreSQL**; `pnpm prisma generate`, `pnpm validate:sql` (25 queries) and `pnpm build` passed. The local test server was stopped. See [migration notes](../migrations.md). `20261215000100_review_assignments` has **not** run in production.
- 177 tests in 15 focused files passed, including dedup, import, transaction routes, setup, rules, matching, upload and aggregation inventory. `pnpm test:splits-postgres` passed 28 tests in four files. Scoped ESLint: zero errors, five unused-variable warnings. `git diff --check` passed.
- `pnpm exec tsc --noEmit` still reports nine pre-existing errors in four unrelated test files: `work-order-row.browser.test.tsx`, `ai-mapping-validation-client.test.ts`, `ledger-change-sets/rule-service.test.ts`, `mcp/finance.test.ts`. Full Vitest and browser smoke were not run for this checkpoint. The successful production build is a separate check.

Use a fresh disposable loopback DB ending in `_test` with explicit port; set `DIRECT_URL`, `DATABASE_URL` and `SPLITS_TEST_DATABASE_URL` to that DB. Run `pnpm db:migrate:deploy`, `pnpm db:guards`, `pnpm prisma generate`, then:

```sh
pnpm test src/lib/dedup.test.ts src/app/api/transactions src/lib/terminology.test.ts src/lib/import-rows.test.ts src/lib/invoice-matching src/lib/ledger/aggregation-inventory.test.ts src/components/upload src/lib/rules src/app/api/setup/business-type
pnpm test:splits-postgres
pnpm validate:sql
pnpm build
```

Commit locally. Pushing `main` auto-deploys the web app. Never run these tests on live data, use `db push` in production or deploy the worker as part of web work.
