# Rental final approval pilot

Final approval is off by default. Enable `TAX_CLOSE_FINAL_APPROVAL_ENABLED=1` in a pilot deployment only after validating the flow on a disposable, reconciled rental fixture. Set `NEXT_PUBLIC_APP_URL` to the pilot's exact application origin. No schema change is required for the pilot as built.

**Pilot-target decision (2026-12-11, owner):** do not create mirror/staging instances for this pilot. Validation is local-disposable-Postgres only (below); a pilot *deployment* (and any prod enablement) still needs explicit owner approval. The flag was **not** enabled anywhere by the 2026-12-11 finish-line work.

1. In the tax-close screen, load the bank-to-tax report. The readiness panel lists blockers. No approval is offered while any blocker remains.
2. For an eligible report, review the scope, statement status, bridge, attribution, and totals. Check the confirmation and choose **Approve and freeze final handoff**.
3. Reload and review if the app reports a conflict. The server recalculates readiness and the preview hash before saving, and the stored final snapshot records the approving user and creation time. Repeat approval of the same current preview returns the existing snapshot.
4. Load **Snapshots** and use the final snapshot's workbook. The content hash identifies the reviewed payload; it is not a hash of the workbook bytes.

MCP and the generic freeze endpoint remain draft-only. The pilot is Schedule E, cash basis, single currency. The readiness check does not validate the contents of a referenced document or prepare a return.

## Validation record (2026-12-11)

- **Real-Postgres fixture suite:** `src/lib/tax-close/final-approval.postgres.ts` (`pnpm test:final-approval-postgres`, disposable loopback `*_test` database, `prisma db push` + the three idempotent `docs/sql` guards applied by the suite; wired into CI). Fixture: TY2025, one USD checking account, one `STANDARD`/`PROPERTY` workspace, one $100 rent receipt allocated `RENT_INCOME` with filing owner + evidence, twelve `RECONCILED` statement periods with `sourceEvidence` (January statement line linked to the receipt; balances tie every month). Proven on the real database: blocker-free preview → approval freezes the exact preview hash as a non-draft snapshot recording the approver → retry returns the existing snapshot → stored snapshot renders the workbook (rent income $100); wrong hash → 409 with no write; a period stripped of evidence → `previewHash: null`, one unready period, approval refused 409; foreign owner → 404.
- **Mocked-Prisma suites** (pre-existing, still the finer-grained blocker matrix): `src/lib/tax-close/report.test.ts` (preview-bound freeze, stale-hash rejection even at unchanged totals, idempotent retry, missing/needs-review/evidence-less periods, zero-activity periods, attribution roles, shared overhead, deposit substantiation below) and `src/app/api/finance/tax-close/[closeId]/approve/route.test.ts` (route 404s unless the deployment opts in).

## Deposit substantiation — implemented

(An earlier version of this note said deposit substantiation was not implemented; that was stale.)

`loadReport` in `src/lib/tax-close/report.ts` cross-checks lease deposit events against the cash lines: `HELD`/`RETURNED` events linked to transactions in the close's accounts must match the `REFUNDABLE_DEPOSIT` allocation lines for the same lease (`depositCashConflicts`), every cash event must be cash- and property-valid, and no lease in scope may have an invalid transfer or a negative roll-forward day (`invalidLeases`). Any hit increments `depositUnsubstantiatedCount`, which surfaces as a `DEPOSIT_UNSUBSTANTIATED` final-approval blocker and in the snapshot totals. `RETAINED_AS_INCOME` / `APPLIED_TO_RENT` events are scheduled separately as non-cash adjustments outside the bank-to-tax bridge, so they never inflate candidate cash rent. Covered by mocked tests (blocked without a lease-linked event; unblocked with a verified `HELD` event plus retained income kept out of the bridge).

## Coverage waivers — NOT implemented (design only)

Today every expected account-month must be `RECONCILED` against current statement evidence (status, `sourceEvidence`, single currency, and a live `reconcilePeriod` re-check) or approval blocks; there is no waiver path on `TaxClose` (financial-statement sets have waivers, tax closes do not). Owner decision 2026-12-11: keep it that way for the pilot — design only, no schema change without separate approval.

If waivers are ever built, the design must preserve the no-approval-while-blockers-remain invariant:

- **Storage:** `TaxClose.coverageWaivers` (Json, additive schema step via the H2 gate), entries `{ accountId, period, explanation, byUserId, at }`, written only through the attended app route — never MCP.
- **Waivable:** missing coverage only — a period with no statement/evidence where the owner confirms the gap (e.g. account opened/closed mid-year, dormant account). **Not waivable:** a mismatched period (statement present but ledger differences unexplained), currency mismatches, unresolved allocations, attribution or deposit blockers.
- **Hash binding:** waivers are part of the preview payload, so the preview hash changes when a waiver is added/removed and approval freezes the exact waiver set reviewed; the snapshot records the waivers and the workbook notes them for the preparer.
- **Scope unchanged:** Schedule E, cash basis, single currency.
