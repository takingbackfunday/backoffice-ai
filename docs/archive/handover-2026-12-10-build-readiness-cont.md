# HANDOVER — next session (build-readiness cont., 2026-12-10)

One-liner: Checkpoint D is shipped and its H2 prod DDL is applied (2026-12-09 incident fixed same day); local `main` == `origin/main` at `8c0e34b`. Goal unchanged: container ready for Dad's material (~1 week) — browser passes + arrival runbook remain. NOT real-data entry yet.

## STATE AT HANDOFF (verified 2026-12-10)

- `git fetch`: clean tree, `main == origin/main` (0 ahead / 0 behind — yesterday's docs commit `dd61629` is pushed). HEAD `8c0e34b` fix(invoices): audit remediation for Create-from-Transactions flow (Phase 1+2) (2026-12-10; CI `48563754665` success, Deploy `48563752899` success).
- `curl https://backoffice.cv/api/health` = ok (14:22Z). Owner totals (USD, 2000→2026, MCP `summarize_transactions`) = **-23,232.08 / 5,100**, verified 2026-12-10 after `8c0e34b`.
- Flags (Fly-verified 2026-12-09, not rechecked 12-10): `TAX_1099_ENABLED`, `LEDGER_SPLITS_ENABLED`, `MCP_TAX_CLOSE_ENABLED`, `MCP_DIRECT_APPROVAL_ENABLED` =1. `INBOUND_RECEIPTS_ENABLED` unset/off — D2 stays inert. MCP catalog now includes `create_direct_bill` (appeared 2026-12-10; requires `finance:write`).
- Prod data (verified 2026-12-09): 0 txns dated 2026; TaxClose 2025 DRAFT x1; 0 tagged categories; 0 payee overrides; 0 `DebtSplitBatch`/`DebtPaymentRule` rows **and 0 `Debt` rows**; 0 TINs; Bill rows = 1 (userId/projectId backfilled by H2), Receipt rows = 12 (source `UPLOAD`). Deployed-but-unused, expected.

## WHAT LANDED SINCE THE 2026-12-09 HANDOVER

- **Push (owner-approved):** `06425ae..10e6a3f` — CI `48270648466` success (incl. new inbound suite), Deploy `48270648676` success.
- **Incident (fixed same day):** deploy landed D code before H2 DDL → full-row Bill/Receipt reads `P2022` (`Bill.userId`, `Receipt.source` missing), proven on a disposable PG pushed with the `06425ae` schema. Lesson: sequence prod DDL before deploys that widen full-row selects, or accept the window knowingly.
- **H2 applied 2026-12-09:** `docs/sql/checkpoint-d-prod-expand.sql` (21 statements: 4 enums, `InboundReceiptAlias`/`InboundEmail`, `Receipt` D2 columns/FK, `Bill` userId multi-step nullable→backfill→required + `workOrderId` relaxed + `projectId`/`source`/indexes/FK). Rehearsed on temp branch `br-falling-band-alb0a1br`; applied migration `f919c1e9-8202-4328-bb42-bb13a8e8be63`; verified in `information_schema`; guards reapplied period-lock → ledger-view → split-sum (view parity 16,422 = 16,422); totals identical.
- `dd61629` (docs) pushed, then `8c0e34b` invoices remediation pushed/deployed 2026-12-10 (totals unchanged).

## OWNER DECISIONS (2026-12-09/10)

- Push + H2: approved and done.
- **D2 H1 deferred** — fixtures only, flag stays off; no Resend/MX/secrets work without a new go.
- **Debt panel pass deferred to H1c/H5** — prod has 0 `Debt` rows, so the payment-rule panel has nothing to attach to; its attended round-trip already rides H1c statements (Checkpoint C exit criteria).
- **Browser passes paused for owner time** ("don't have time now", 2026-12-09) — scripts ready below; owner drives clicks signed-in, agent verifies MCP/Neon read-backs + totals after each step.

## GOAL NOW (unchanged)

Container ready for Dad's arrival (~1 week from 2026-12-09). Remaining container work:

1. **Browser passes owed** (fixtures/small reversible rows, record outcomes):
   - **Splits drawer Save/Remove — READY.** Txn `cmnjxoshd00i1ykoegdn2bbnb` (SOLI HOME CENTER TRUE, 2025-12-10, -7.11), currently unsplit rev 3. Create -4.00/-3.11 → verify rev 4; remove via single-line save (F1 fix, deployed) → verify unsplit + totals.
   - **1099 tagging + payee-rule UI — READY.** `/categories` `is1099Trackable` toggle on/off (baseline tagged = 0); payee `networkDisposition` set/reset (baseline = 0); vendor-detail trackable checkbox round-trip. **Never enter a TIN** (rotation gate). Verify by Neon counts.
   - **D1 vendors bill modal — READY** (H2 done). `/vendors` "+ Bill": $1.00, billNumber `BROWSER-PASS-D1`, today. Verify via `list_bills` (source `MANUAL`, `workOrderId` null, `projectId` set). Cleanup: no UI/MCP delete exists → owner-confirmed single-row DELETE via Neon `run_sql` by exact id.
   - **Debt payment-rule panel — deferred** to H1c/H5 (0 Debt rows).
   - **D2 receipts email panel — deferred** with H1 (flag off in prod; local pass needs Clerk keys not present locally; inbound fixtures green + CI-passed).
2. **Arrival runbook** per material type (bank files, debt statements, vendor/W-9 docs, emailed receipts): staged intake → preview → owner review → apply → freeze/workbook; incomplete/duplicate/unexpected-format handling. **Not drafted yet.**
3. **Checkpoint F build-hygiene** may proceed (fixture gate sweep mostly done 2026-12-09; doc-lag cleanup: roadmap/E-report stale "flag off" lines).

## UNCHANGED GATES

- Rotate the Neon credential **before** the first real TIN is stored. TIN app-only, last-4 display, MCP `tinStatus` only.
- Never push / deploy / set Fly secrets / run prod DDL without explicit owner approval. Prod DDL via Neon MCP only (project `steep-frost-95906057`): prepare → temp-branch rehearsal → owner confirms exact SQL → `complete(apply_changes=true)` → verify `information_schema` → reapply guards (period-lock → ledger-view → split-sum) → totals check. Never `prisma db push` to prod; never rerun expand scripts.
- Push to `main` triggers CI **and** Deploy independently. Verify BOTH via `gh run list --repo takingbackfunday/backoffice-ai`, then `curl https://backoffice.cv/api/health`; never `fly logs`. CLAUDE.md: commit locally, push only on explicit ask.
- D2 H1 before flag-on: Resend receiving + MX for `inbound.backoffice.cv`, `RESEND_INBOUND_WEBHOOK_SECRET`, verified Clerk sender addresses, private-storage confirmation.
- Hard downstream dates (not current tasks): 1099 usable 2027-01-15; forms due 2027-02-01, filed externally by owner/preparer; app never files/sends CSV.

## GOTCHAS

- Node 20 via nvm before every command. Component cap 400 lines. App routes zod v3 (`'zod'`); lib zod/v4 (`'zod/v4'`). No BigInt literals.
- New Transaction readers → classify in `src/lib/aggregation-inventory.test.ts` REGISTRY. New pages need `page.capabilities.ts` + `pnpm run build:capabilities`. New MCP tools → `docs/mcp-product-parity.md` + `docs/finance-mcp.md`.
- Local disposable PG: create DBs `*_test`, `prisma db push` (fresh/reset when required columns added), suites apply guard scripts themselves EXCEPT allocation/phase-one. Sandbox quirk: `psql`/`pg_isready` over TCP take minutes; Node `pg` TCP instant; use Unix-socket `psql` (`-h /private/var/folders/.../T/opencode -p 55432`) for admin. Local real-DB scripts: load `DATABASE_URL` from repo CLAUDE.md programmatically, never print/commit secrets.
- Multi-tenant prod (7 users): owner-scoped only.

## IMMEDIATE FIRST STEPS FOR NEXT SESSION

1. `cd ~/backoffice-ai && git fetch origin && git status --short --branch && git log --oneline -3 && curl -sS https://backoffice.cv/api/health`
2. When owner has ~10 minutes: browser passes in order splits → 1099 → D1 (scripts above). Record outcomes in a browser-pass record doc; commit locally. No push without explicit ask.
3. Then arrival runbook. No real Dad data yet.

## REFERENCES

`docs/checkpoint-d-phase-two-report.md` · `docs/handover-2026-12-09-build-readiness.md` (continuation outcome at end) · `docs/sql/checkpoint-d-prod-expand.sql` · `docs/prd-accounting-depth-and-close-velocity.md` + `docs/sdd-accounting-depth-and-close-velocity.md` (SDD §3.11/§3.12 = D spec) · `docs/roadmap-accounting-depth-phase-two.md` (§6 arrival checklist, §9 tracker) · `docs/checkpoint-b/c/e-phase-two-report.md` · `docs/h5-splits-review-2026-12-08.md` · `docs/finance-mcp.md` · `docs/mcp-product-parity.md`
Key code: `src/lib/mcp/obligations-data.ts` · `src/lib/inbound-receipts/{routing,service,resend,config}.ts` · `src/app/api/bills/**` · `src/app/api/webhooks/inbound-receipt/route.ts` · `src/components/vendors/direct-bill-modal.tsx` · `src/components/receipts/email-in-panel.tsx` · `src/components/transactions/split-drawer.tsx`
