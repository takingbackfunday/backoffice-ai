# Handover 2026-12-11 — tax-flow development finish-line

**One-liner:** the tax-flow development line is code-complete and locally proven; what remains is owner-only by design (signed-in browser eyeball, real-data/preparer reviews, credential rotation, pilot/prod flag decisions). This change set (`19975e1` on top of `276bbf3`) was pushed and deployed 2026-12-11 on explicit owner instruction — **push-only: no prod flags were changed** (final approval and inbound receipts remain off). CI `48791438222` and Deploy `48791438005` both completed success; prod `/api/health` ok afterwards. No schema, API, or MCP files changed.

Base: `276bbf3` (docs: /tax consolidation note + period-lock message) on `main`. Node 20 (`$HOME/.nvm/versions/node/v20.20.2/bin`), pnpm 10.32.1.

## Owner decisions taken this session (2026-12-11)

1. **Browser proof:** code + disposable-Postgres proofs now; the owner does the final signed-in eyeball on prod. (No local Clerk secret exists — `.env.local` holds only upload/OpenRouter keys; `fly.toml` carries only the public `pk_live` — so a local signed-in run was not possible without new credentials.)
2. **Coverage waivers:** design-only, no schema change (see `docs/tax-close-final-approval.md`). Deposit substantiation was already implemented — the stale doc claim is corrected.
3. **Final-approval pilot:** no mirror/staging instances. Validation is local disposable Postgres only; the flag is **not** enabled in prod or anywhere else.

## P0 — browser proofs: what was proven, and what is still yours

| # | Surface | Proof landed 2026-12-11 | Still needs your signed-in eyeball |
|---|---|---|---|
| 1 | `/tax` hub | New render suite `src/app/tax/page.browser.test.tsx` (5 tests): year switcher + 2000–2100 bounds, all five progress steps, every download link (tax-close-export xlsx, statements-export pdf+xlsx, 1099 CSV), `#tax-documents` / `#vendor-tins` / `#period-lock` anchors (exactly one period-lock anchor in both states), masked TIN `••••6789`, no `taxIdCipher` in markup. Prod unauthed probe: `/tax` returns the same Clerk-gate 404 as `/dashboard` (route exists; `/api/health` 200) | Click through on prod: year switch, download each file, edit a vendor TIN → save → refresh, check/advance the period lock |
| 2 | Sidebar | Render test proves Tax Hub is absent from initial markup inside More Options. Code audit: `isTaxRoute` (`/tax`, `/tax-close*`, `/tax-1099*`, `/financial-statements*`) drives highlight + auto-open of View Finances/More Options (`src/components/layout/sidebar.tsx`) | Confirm highlight + auto-open visually on `/tax-close` and `/financial-statements/*` |
| 3 | Splits drawer Save/Remove single-line (F1) | `pnpm test:splits-postgres` re-run on disposable PG: **10/10**, incl. single-line UNSLIT promotion restoring category/project, CAS 409, lock blocks. Drawer code audit: single-line Save → PUT 1 line → service promotion; Remove button guides multi-line → reduce-to-single-line-and-save | One real split → reduce to one line → Save in the browser |
| 4 | Vendor "Add bill" with vendor assigned | New render suite `src/components/projects/work-order-row.browser.test.tsx` (3 tests): trigger shown with vendor, blocked prompt without, form names the inherited vendor (no picker). Root `use-work-orders.createBill` passes `wo.vendor.id`; API validates owned vendor | Submit a real bill in the browser (PDF optional) |

### Minimal fixes made (all UI-only, de-clutter intent kept)

- `src/components/tax-hub/tax-documents-section.tsx`: the 1099 CSV download link no longer renders when the 1099 report itself errored (e.g. an unpublished threshold year) — previously it linked to a JSON error response. (Step 4 in the progress section already only linked on success.)
- `src/app/tax/page.tsx`: year-switcher arrows are disabled outside the accepted 2000–2100 range instead of silently bouncing back to the latest close year.
- `src/components/layout/sidebar.tsx`: `usePathname()` null-guard (`?? ''`) so the tax-route checks can't throw during prerender/null-pathname renders.

No other breakage was found. Noted but deliberately **not** changed (pre-existing patterns, outside the UI-only guardrail): `use-work-orders` fails silently on non-OK bill creates, and the work-order bill API accepts any owned `vendorId` rather than requiring the work-order's vendor — the UI always sends the work order's vendor.

## P1 — finish-line gaps

- **Final-approval pilot (#5):** validated on a real disposable reconciled rental fixture — new suite `src/lib/tax-close/final-approval.postgres.ts` + `vitest.final-approval-postgres.config.ts` + `pnpm test:final-approval-postgres` + CI step (4/4 locally): blocker-free preview → approve freezes the exact hash (non-draft, approver recorded) → retry returns existing snapshot → workbook renders; wrong hash 409; evidence-stripped period blocks; foreign owner 404. `TAX_CLOSE_FINAL_APPROVAL_ENABLED` was **not** enabled anywhere; enabling it anywhere still needs your explicit go.
- **Coverage waivers + deposit substantiation (#6):** deposit substantiation is implemented (lease-event ↔ cash-line cross-check, `DEPOSIT_UNSUBSTANTIATED` blocker, non-cash retained/applied income scheduled outside the bridge) — docs corrected in `docs/tax-close-final-approval.md`. Coverage waivers remain unimplemented by owner decision; the design (attended writes, missing-coverage-only, hash-bound, Schedule E/cash/single-currency, no-approval-while-blockers-remain) is recorded in the same doc. No schema change.
- **2027+ 1099 thresholds (#7):** 2027 is now published — **$2,100** (IRS Rev. Proc. 2026-35 §.52; verified 2026-12-11 directly against the IRS-published PDF, p.23: "For payments made in calendar year 2027, the reporting threshold for payments described in § 6041(a) is $2,100"). Added `2027: 210_000` to `src/lib/tax-1099/thresholds.ts` with boundary tests (2,099.99 / 2,100.00); 2028+ still refuses unpublished. `docs/finance-mcp.md` and SDD §3.13.6 updated to match.
- **Checkpoint F close-out (#8):** roadmap tracker (§9, checkpoints B–F + H5) and §E threshold/test lines updated with 2026-12-11 states; this handover written; `docs/mcp-product-parity.md` untouched and still exact — **no new pages or MCP tools** were added (new tests/configs only), and the parity test passes in the full suite.

## Verification gates (2026-12-11, Node 20)

- `pnpm run build:capabilities --check` ✅ (54 capabilities; generated file unchanged)
- `pnpm lint` ✅ 0 errors (86 pre-existing warnings) — note: the handover's `pnpm lint994` script does not exist in `package.json`; `pnpm lint` is the gate
- `pnpm test` ✅ **1402 passed** (120 files; +8 new render tests, threshold boundary updates)
- `pnpm test:tz` ✅ 115 passed
- `pnpm test:splits-postgres` ✅ 10/10 · `pnpm test:tax1099-postgres` ✅ 7/7 · `pnpm test:final-approval-postgres` ✅ 4/4 (own disposable `*_test` DBs on a local PG 17 cluster, port 55432)
- `DIRECT_URL="postgresql://x:x@localhost/x" pnpm build` ✅ (`/tax` builds as dynamic)
- `git diff --stat`: **no** `prisma/schema.prisma`, `src/app/api/**`, or `src/lib/mcp/**` changes (guardrail held)

Disposable PG note: local `psql` over TCP was very slow to first-connect on this machine; Node `pg`/Prisma over TCP were fine. Unix-socket admin (`psql -h <sockdir>`) is instant. The cluster lives under the session temp dir and can be deleted with it.

## Git state

Pushed to `main` and deployed 2026-12-11 on explicit owner instruction (**push-only; prod flags unchanged**): commit `19975e1`, CI run `48791438222` success, Deploy run `48791438005` success, `https://backoffice.cv/api/health` ok after deploy. (This docs note landed in the follow-up docs commit.)

Changed/added: `src/app/tax/page.tsx`, `src/components/layout/sidebar.tsx`, `src/components/tax-hub/tax-documents-section.tsx`, `src/lib/tax-1099/{thresholds.ts,compute.test.ts}`, `src/app/tax/page.browser.test.tsx`, `src/components/projects/work-order-row.browser.test.tsx`, `src/lib/tax-close/final-approval.postgres.ts`, `vitest.final-approval-postgres.config.ts`, `package.json` (one test script), `.github/workflows/ci.yml` (one PG step), `docs/{tax-close-final-approval.md,finance-mcp.md,sdd-accounting-depth-and-close-velocity.md,roadmap-accounting-depth-phase-two.md}` + this file.

## Still yours (unchanged human/data gates — not coding tasks)

- Signed-in eyeball of the four P0 surfaces above (checklist in the table).
- Dad's material arrival (~mid-Dec 2026): staged intake → preview → owner review → apply → H5 (`docs/arrival-runbook.md`); real-debt round-trip (C/H1c) once statements exist; escrow check (H1f).
- Neon credential rotation **before** the first real TIN is stored (H3) — the TIN panel is proven with a fake fixture TIN only.
- Resend/MX + `INBOUND_RECEIPTS_ENABLED=1` (D2), whenever you choose.
- Any decision to deploy this change set, and any decision to enable `TAX_CLOSE_FINAL_APPROVAL_ENABLED=1` anywhere.
