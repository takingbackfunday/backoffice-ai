# MCP pass record — 2026-12-10 (build-readiness continuation)

Owner direction (2026-12-10): for taxes, MCP matters more than the UI, so run the
owed pass tests via MCP instead of browser clicks. This record covers what was
exercised via MCP against prod, and — explicitly — what MCP cannot reach today.
It does **not** close the browser-only items (splits drawer UI save path, vendor
bill modal, `/categories` and payee-manager toggles); those remain unverified in
the browser and are only worth doing if owner wants UI proof.

Environment: `origin/main` at `8c0e34b`; local-only handover commit `cc3d52f`
on top. `GET https://backoffice.cv/api/health` = ok. No push, deploy, prod DDL,
Fly secret change, or TIN entry in this pass. No code changed.

## Baselines (owner-scoped, before writes)

| Check | Result |
|---|---|
| Owner totals, USD 2000-01-01 → 2026-12-31 (`summarize_transactions`) | net **-23,232.08** / 5,100 (matches 2026-12-10 verified total) |
| Categories with `is1099Trackable = true` (Neon count) | 0 |
| Payees with `networkDisposition IS NOT NULL` (Neon count) | 0 |
| Payees linked to a vendor (`vendorId IS NOT NULL`, Neon count) | 0 |
| Owner vendors (Neon count) | 0 — the only `Vendor` row in the DB belongs to another tenant (a TEST-named studio vendor); it was deliberately not probed or written |
| Owner bills (`list_bills` + Neon count) | 0 |
| Debts (Neon count) | 0 |
| Owner transactions dated 2026 (MCP 1099 scope below) | none in preview |

## Results

| # | Test | Via | Result |
|---|---|---|---|
| 1 | Splits create → verify → unsplit on txn `cmnjxoshd00i1ykoegdn2bbnb` (SOLI HOME CENTER TRUE, 2025-12-10, -7.11) | MCP `set_transaction_splits` / `get_transaction_splits` | **PASS** — see detail below |
| 2 | 1099 readiness preview, TY2025 | MCP `preview_1099_readiness` | **PASS** — threshold 600.00, scope `TAX_CLOSE`, 26 accounts; candidate 16,542.75; excludedNetwork 5,271.71; atOrAboveThreshold 14,597.75; ready 0.00; 24 rows, all `UNLINKED_PAYEE_REVIEW` / `BELOW_THRESHOLD` (vendorId null, `tinStatus` null — no TIN digits anywhere) |
| 3 | 1099 readiness preview, TY2026 | MCP `preview_1099_readiness` | **PASS** — threshold 2,000.00, scope `ALL_ACCOUNTS`, 0 rows, all totals 0.00 (no owner 2026 ledger yet, as expected) |
| 4 | Category `is1099Trackable` toggle on/off | — | **BLOCKED via MCP** — neither `list_categories` output nor `update_category` exposes the field (`src/lib/mcp/finance-tools.ts`, `src/lib/mcp/output-schemas.ts`). App route only. Baseline remains 0 tagged. |
| 5 | Payee `networkDisposition` set/reset | — | **BLOCKED via MCP** — `list_payees` / `update_payee` expose only `name` / `defaultCategoryId`. The app route supports it (`src/app/api/payees/[id]/route.ts`: `REPORTABLE` / `NETWORK` / null) and the payee manager UI uses it; MCP does not. Baseline remains 0 overrides. |
| 6 | Vendor tax-profile trackable round-trip | MCP `update_vendor_tax_profile` (exists; returns `tinStatus` only, no TIN field) | **BLOCKED** — owner has 0 vendors and MCP has no `list_vendors` / `get_vendor` / `create_vendor` tool, so there is no owned vendor to exercise. The one DB vendor belongs to another tenant and was not probed. |
| 7 | Payee → vendor link / unlink | MCP `link_payee_to_vendor` (exists) | **BLOCKED** — same reason as #6 (no owned vendor). |
| 8 | D1 direct bill ($1.00, `BROWSER-PASS-D1`) | MCP `create_direct_bill` (exists, requires `finance:write`) | **BLOCKED** — same reason as #6 (no owned vendor). Browser modal also not exercised. No bill row created; nothing to clean up. |
| 9 | Debt payment-rule panel | — | Deferred per handover (0 Debt rows; rides H1c/H5 on arrival). Unchanged. |
| 10 | D2 receipts email panel | — | Deferred with H1 (`INBOUND_RECEIPTS_ENABLED` off in prod). Unchanged. |

## Splits detail (test 1)

- Before: unsplit, `splitRevision` 3, amount -7.11, category = supplies default
  category, project = Sandy Hills.
- Create (idempotency key `mcp-pass-splits-create-2026-12-10`, expected rev 3):
  lines -4.00 / -3.11, both carrying the parent category and project →
  `splitRevision` 4. Read-back identical. Totals unchanged
  (-23,232.08 / 5,100). TY2025 1099 preview unchanged (candidate 16,542.75).
- Remove (idempotency key `mcp-pass-splits-remove-2026-12-10`, expected rev 4):
  single line -7.11 → `splitRevision` 5, `splits: []`, parent category and
  project restored. Totals and TY2025 preview unchanged again.
- Neon final read-back: `Transaction.splitRevision = 5`, 0 `TransactionSplit`
  rows for the transaction. End state = start state except the CAS revision
  (expected; revisions only move forward).
- Caveat: this proves the MCP split path on current prod (consistent with the
  2026-12-08 H5 MCP pass). It does **not** prove the browser drawer's
  single-line-save UI code path (the F1 fix); only a browser pass can.

## MCP tax gaps found (decision for owner)

Given MCP-first for taxes, these are the gaps that block MCP-only operation:

1. Category `is1099Trackable` absent from `list_categories` output and
   `update_category` input.
2. Payee `networkDisposition` (and `vendorId`) absent from `list_payees`
   output and `update_payee` input.
3. No vendor discovery/creation in MCP: no `list_vendors` / `get_vendor`, so
   `update_vendor_tax_profile`, `link_payee_to_vendor`, and
   `create_direct_bill` cannot be exercised until a vendor exists and is
   discoverable. (Creating the first real vendor is also an arrival/H1
   decision, not a test side effect.)

Closing 1–2 is a small MCP-parity change (output/input schemas in
`src/lib/mcp/output-schemas.ts` + `finance-tools.ts` / `tax1099-data.ts`,
plus `docs/finance-mcp.md` and `docs/mcp-product-parity.md`, plus tests).
Item 3 needs a product decision on vendor read/create scope. No code was
changed in this pass; either accept the app-only toggles or schedule the
parity work (Checkpoint F candidate).

## Final state

- Totals unchanged: -23,232.08 / 5,100 USD (2000 → 2026).
- Splits target unsplit at rev 5; no other rows written.
- No TIN entered or read (MCP exposes `tinStatus` only; rotation gate
  unchanged and still ahead of the first real TIN).
- No push/deploy/DDL. This record is committed locally only.

## Follow-up implemented locally same day (2026-12-10)

Owner approved closing the MCP gaps above. Implemented locally on `main`
(not pushed; deploy needs the usual explicit go):

- `list_categories` returns `is1099Trackable`; `update_category` toggles it
  (create leaves the default `false`; the toggle routes through the
  locked-impact confirmation like name/group/statement-role changes).
- `list_payees` returns `vendorId` + `networkDisposition`;
  `create_payee` / `update_payee` set `networkDisposition`
  (`REPORTABLE`/`NETWORK`, null clears). Vendor linking stays on the
  dedicated, ownership-validating `link_payee_to_vendor` rather than being
  duplicated on `update_payee`.
- New read-only `list_vendors` / `get_vendor` behind `TAX_1099_ENABLED=1`
  (same gate as the other vendor-tax tools): list returns
  classification/attorney/trackable + `tinStatus` only (no addresses, never
  TIN digits); `get_vendor` mirrors the update response including mailing
  address. Foreign vendor → not found; another owner's vendors never list.

Verification: `finance.test.ts` 106 passed (updated 1099 catalog is
28 tools with the flag / 23 without; new category, payee and vendor cases),
full unit suite 118 files / 1,394 passed, `test:tz` passed,
`tsc --noEmit` clean, eslint clean on changed files, disposable-Postgres
`test:tax1099-postgres` 7 passed (including a new list/get owner-isolation
test). Parity docs updated (`docs/finance-mcp.md`,
`docs/mcp-product-parity.md`).

Still open after deploy: exercising the vendor round-trip needs an owned
vendor (arrival/H1) — `list_vendors` returns `[]` for the owner until then,
which is itself the correct MCP-visible result. This follow-up made no prod
writes; the catalog change lands only on deploy.

### Deploy verification (owner-approved push, 2026-12-10)

- Pushed `8c0e34b..17b6ac1`. CI `48570874483` success; Deploy `48570874414`
  success; `GET /api/health` ok.
- Verified live through tools already in the session catalog:
  `list_categories` now returns `is1099Trackable` (false sample),
  `list_payees` now returns `vendorId` and `networkDisposition` (null
  samples), owner totals unchanged (-23,232.08 / 5,100).
- `list_vendors` / `get_vendor` are deployed server-side (same
  `TAX_1099_ENABLED=1` registration block as `preview_1099_readiness`) but
  were **not** visible in the agent session's MCP catalog — the client's
  tools/list is stale and no in-session reconnect is available. Owner
  reconnect/restart of the MCP client is required to pick them up (retry
  once if the first reconnect times out). Expected first result once
  reconnected: `list_vendors` → `[]` for the owner (0 vendors).
- **Reconnect verified same day:** after the owner reconnected the MCP
  client, `list_vendors({})` returned `{"items":[],"nextPage":null}` (0
  owned vendors, as expected) and `get_vendor` on a bogus id returned the
  generic not-found error with no data exposed. The 1099 vendor/category/payee MCP additions are live (note: overall app-wide MCP parity remains partial — see `docs/mcp-product-parity.md`).
