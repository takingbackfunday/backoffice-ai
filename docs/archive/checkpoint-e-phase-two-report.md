# Checkpoint E — 1099 readiness: report

**Status:** Stack complete and deployed (v333, 2026-12-08) with `TAX_1099_ENABLED` **off** (bare boolean, owner-confirmed design). Real-data review (H5) still pending owner inputs H1a (2026 import) + H1b (vendor/W-9 list); the flag is enabled only on explicit owner approval, and the report is relied on only after the owner/preparer H5 review. *(Superseded 2026-12-10: `TAX_1099_ENABLED=1` in prod, Fly-verified 2026-12-09; MCP parity for the category/payee/vendor tags shipped and verified live 2026-12-10 — see `docs/mcp-pass-record-2026-12-10.md`. H5/preparer review still pending before reliance.)*

## Delivered

- **Pure core** (`src/lib/tax-1099/`): `thresholds.ts` (2025 $600 / 2026 $2,000, ≥ rule, unpublished years refuse), `compute.ts` (positive candidate rules, never-candidate exclusions, card/network exclusion with versioned patterns + per-payee override input, vendor resolution Bill → Payee, exemption/attorney rules, statuses), `export-csv.ts`.
- **Service** (`service.ts`): ledger-line loader scoped to the tax year's tax-close accounts (fallback: all accounts), split expansion via `loadLedgerLines` (gate-3 registry: migrated), `linkPayeeToVendor`, `updateVendorTaxProfile`, TIN seal/last-4/serialize helpers.
- **Routes:** `GET /api/finance/tax-1099?year=`, attended CSV `GET …/export`, `GET …/enabled` (sidebar probe); vendor GET/list/PATCH + create sanitize secrets and accept tax-profile fields; payee PATCH accepts `vendorId`. All 1099 surfaces 404 while the flag is off.
- **UI:** `/tax-1099` report page + capability sidecar, sidebar entry behind the enabled probe, vendor-detail tax section (classification, mailing address, attorney/trackable, write-only TIN with last-4 display).
- **MCP:** `preview_1099_readiness` (read; totals/statuses/`tinStatus` only), `link_payee_to_vendor`, `update_vendor_tax_profile` (no TIN field by construction) — registered only when `TAX_1099_ENABLED=1`; docs (`finance-mcp.md`) + parity inventory updated. *(2026-12-10: `list_vendors`/`get_vendor` reads added in the same gate; category `is1099Trackable` and payee `networkDisposition`/`vendorId` exposed on the base catalog tools.)*
- **Secrets:** `secret-box` gained purpose-scoped keys (default stays legacy bank-import); TINs seal under `vendor-tin`.

## Pinned semantics / deviations

- **Flag:** bare `TAX_1099_ENABLED`, default off in code (owner decision 2026-12-08, mirroring splits); prod set to `1` on owner approval (Fly-verified 2026-12-09).
- **Status order** at/above threshold: EXEMPT checks first (classification / non-trackable, attorneys always listed), then `UNKNOWN_CLASSIFICATION` → `MISSING_W9` → `MISSING_TIN` → `MISSING_ADDRESS` → `READY`.
- **Never-candidate groups beat owner-tagged categories** (SDD "never" list is absolute); excluded statement roles likewise.
- **`CAPITAL_PURCHASE` to an unlinked payee** lands in `UNLINKED_PAYEE_REVIEW` (trackability unconfirmable until linked) rather than being dropped.
- **Legacy plaintext `Vendor.taxId`** counts as TIN-present (and supplies last-4) until replaced by a sealed value; the plaintext retirement (SDD §2.4) remains a separate multi-step later. New writes never store plaintext.
- **Owner-tagged categories + per-payee network overrides:** landed after the initial deploy (`Category.is1099Trackable`, `Payee.networkDisposition` enum, service loader wired, category toggle + payee payment-method UI). H2 prod step applied 2026-12-08 (owner-confirmed exact SQL, migration `f62a2ded-4e66-4fc4-9f5c-2bee46d70005`, guards reapplied, owner totals unchanged); contract-labor categories become candidates via tagging.
- Seeded group alias `Commissions & fees` is treated as a service group alongside `Commissions`.

## H2 execution (2026-12-08, owner-confirmed exact step)

Prod DDL via Neon MCP on project `steep-frost-95906057`: `prepare_database_migration` rehearsed all 13 statements cleanly on a temp branch, then `complete_database_migration(apply_changes=true)` applied (migration `c9f23cdf-0160-420e-8970-967656d54ff8`, temp branch deleted). Added: `VendorTaxClassification` enum; `Vendor.taxClassification/isAttorney/is1099Trackable/mailingAddress/taxIdCipher`; `Payee.vendorId` (FK SetNull); `Debt.interest1098`; `DebtPaymentRule` table. Columns verified in `information_schema` afterwards; idempotent scripts reapplied in order (`period-lock-guard.sql` → `ledger-line-view.sql` → `split-sum-guard.sql`, statement-wise via `run_sql_transaction`). Owner totals byte-identical post-DDL (`-23,232.08 / 5,100`). The same step also landed Checkpoint C's tree schema in prod (its service remains unbuilt).

**Rotation warning stands:** rotate the Neon credential before the first real TIN is stored (SDD §7 / roadmap rule 10). No TIN was stored by this checkpoint's tests against prod (smoke was read-only).

## Evidence

- Unit: `compute.test.ts` 16 tests (boundaries $599.99/$600.00 and $1,999.99/$2,000.00, exclusions, network rules + overrides, exemptions/attorney, status order, CSV escaping); secret-box purpose isolation; MCP exposure test (absent off / exactly 3 tools on, counts 23 → 26; updated 2026-12-10: 5 tools on with `list_vendors`/`get_vendor`, counts 23 → 28).
- Disposable PG: `test:tax1099-postgres` 5 tests (close-scope vs fallback, split expansion, personal/wrong-year exclusion, linking, profile update, TIN seal/serialize, isolation) — green locally and in CI (new CI step, own `backoffice_tax1099_test` DB).
- Full unit suite green (1363 tests; gate-3 inventory updated for the new service), tz suite green, `validate:sql` 23 queries OK, production build green.
- Real-data smoke (read-only, owner 2025): scope `TAX_CLOSE` over 26 accounts — candidate **$16,542.75**, excluded network **$5,271.71**, at/above threshold **$14,597.75**, 24 rows all `UNLINKED_PAYEE_REVIEW`, $0 ready (no links/classifications/W-9s yet — the H1b worklist, as expected).
- Deploy: CI + Fly `completed / success`; health `ok`; live MCP catalog has no 1099 tools while the flag is off; owner totals unchanged post-deploy. *(Flag since enabled: catalog carries the 5 tools behind `TAX_1099_ENABLED=1`, verified live 2026-12-10 including `list_vendors` → `[]`.)*

## Remaining before reliance (exit criteria left)

- H1a: 2026 import (through December) — the 2027-01-15 gate needs the report usable on TY2026 books.
- H1b: payee→vendor links (MCP or UI), vendor classifications, W-9/TIN/address collection (TIN entry app-only, after credential rotation).
- ~~Owner enables `TAX_1099_ENABLED=1` (H4)~~ — done (prod =1, verified 2026-12-09); H5 review with the preparer still pending ("potentially reportable" only; owner files externally).
- Follow-ups: plaintext `taxId` retirement (§2.4 multi-step).
