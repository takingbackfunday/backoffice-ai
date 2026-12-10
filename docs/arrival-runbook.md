# Arrival runbook — Dad's material (container-ready, drafted 2026-12-10)

**Purpose.** When Dad's 2026 records arrive (~1 week from 2026-12-09), run each
batch through the same staged flow so nothing unreviewed reaches the ledger:
**stage → preview → owner review → apply → verify → (later) freeze/workbook.**
Companion state: `docs/mcp-pass-record-2026-12-10.md` (baselines below),
`docs/roadmap-accounting-depth-phase-two.md` §6 (data track checklist).

**Pre-arrival baselines (owner-scoped, verified 2026-12-10).** Owner totals
USD 2000→2026: **-23,232.08 / 5,100**. Owner 2026 transactions: none. Tagged
1099 categories: 0. Payee network overrides: 0. Payee→vendor links: 0.
Vendors: 0 (`list_vendors` → `[]`, verified live after MCP reconnect).
Bills: 0. Debts: 0. Flags in prod: `TAX_1099_ENABLED`,
`LEDGER_SPLITS_ENABLED`, `MCP_TAX_CLOSE_ENABLED`,
`MCP_DIRECT_APPROVAL_ENABLED` = on; `INBOUND_RECEIPTS_ENABLED` **off**.

## Hard gates (stop conditions)

| Gate | Rule |
|---|---|
| Rotation before TIN | Rotate the Neon credential **before the first real TIN is stored**. §3 TIN entry is blocked until then; everything else can proceed. |
| Owner review before apply | No batch is applied to prod until the owner has seen its preview (counts, dates, control totals, exceptions). Agent verifies by read-back after. |
| Destination confirmed | Per batch, confirm the destination account(s)/project(s) in the owner's account. Multi-tenant prod: owner-scoped only, never another user's rows. |
| Email-in is gated | Emailed-receipt capture (§4) is **not** live until H1 completes (Resend receiving + MX, webhook secret, verified senders, private storage). Manual receipt upload works today. |
| No invented evidence | Never invent a balance, date, amount, classification, or TIN. Missing evidence → visible worklist entry, not a guess. |

## §0 Standing flow for every batch

1. **Stage.** Save originals unedited in a staging folder named
   `YYYY-MM-DD_<account-or-vendor>_<period>_<source>` (e.g.
   `2026-12-17_checking_2026-01_CSV`). Originals are evidence; never edit in
   place — fixes go in the app/import mapping, not the source file.
2. **Preview.** Produce, before any write: row count, date range, per-currency
   totals, duplicate count, parse/mapping errors, and the statement's own
   control totals (beginning/ending balance, total credits/debits) where printed.
3. **Owner review.** Walk the exception list (parse errors, ambiguous rows,
   uncategorized/unlinked rows, duplicates to skip). Owner confirms the mapping
   and the apply list.
4. **Apply.** One batch at a time through the normal path (upload import, MCP
   tool, or app form). MCP writes are owner-stated with idempotency/CAS where
   the tool supports it; a rejected/stale write must leave no partial change.
5. **Verify.** Read back: totals vs preview/control totals, counts, first/last
   dates, and the specific rows changed. Record expected vs actual deltas
   (e.g. "1,240 statement lines − 38 duplicates − 2 balance-marker rows =
   1,200 imported"). Any unexplained delta stops the next batch.
6. **Record.** Note batch, source files, preview numbers, owner decisions,
   apply result, and verification in the session record doc (local commit;
   push only on explicit ask).

Surfaces used repeatedly below: `summarize_transactions` (totals by currency),
`list_transactions` (row read-back), `preview_1099_readiness`,
`preview_financial_statements` / `get_finance_export` (parity spot-checks).

## §1 Bank files (CSV / Excel / PDF statements)

Alternative already built: bank-API fetch via the attended worker
(`BANK_IMPORT_ENABLED`) — use file intake when Dad brings exports; the worker
path needs a live signed-in session per bank and is not required for arrival.

1. **Stage** each export/statement per §0. Jan–Nov 2026 now; December only
   after month-end (never import a partial month as final).
2. **Preview in `/upload`.**
   - Structure detection runs first (`analyzeCsv`): delimiter sniffing, real
     header row found after Chase/BofA-style summary preambles, headerless
     files get synthesised columns. Split debit/credit columns use
     `amountMode: 'split'` — the non-zero side is signed, sides are never
     added/subtracted, and a row with both sides populated is flagged, not guessed.
   - Column mapping: AI suggestions with confidence shown in the select;
     ≥99% auto-apply but are marked pending (highlight + Undo/Keep). Owner
     confirms or corrects mapping per account; profiles persist per format.
   - Amounts parse via `parseAmount` (European decimals, `$ € £`, parentheses/
     trailing-minus negatives). Dates parse structured-first; never raw `Date`.
   - Reconciliation: declared statement totals (when present in the preamble)
     are compared and mismatches warned in the UI — resolve before apply.
   - PDF statements: `parseStatementRows` — a malformed/truncated extraction
     **errors visibly** (it is not an empty result); a valid statement with no
     rows is a 400. Retry/re-export the PDF rather than hand-typing rows.
3. **Duplicates.** Import dedupes by `duplicateHash` (account + date + amount +
   description) against existing rows and within the file; the skipped count is
   reported. Expected on re-import/overlap periods; *unexpected* skips mean the
   mapping or period overlap is wrong — stop and compare before applying more.
4. **Unexpected formats → quarantine, don't guess.**
   - Unquoted delimiter in a memo: row is repaired only when exactly one repair
     is plausible; otherwise flagged for owner decision.
   - Prose/balance-marker rows ("Beginning balance as of …") are not imported
     as transactions.
   - Multi-sheet Excel: pick the sheet in the dropzone; sheets convert to CSV
     text (formatted values, never Excel serial numbers) and follow the CSV path.
   - A file that detects no usable columns/dates does not import. Fix the
     export (re-download with headers) or map explicitly — never invent columns.
5. **Apply.** Import creates the batch + transactions. Categorization rules are
   previewed (`preview_categorization_rule`) before any rule apply; splits via
   `set_transaction_splits` only (CAS revision + idempotency key).
6. **Verify.** Per account/currency: `summarize_transactions` delta equals the
   preview delta; first/last dates match the statement period; count delta
   reconciles per step 5 of §0. Spot-check Beginning→Ending arithmetic against
   the statement where printed. Then work the uncategorized queue.

## §2 Debt statements (dated balances; vehicle loan — leases are not debt)

1. **Stage** statements; transcribe **anchor** date+balance pairs exactly as
   printed. Never interpolate or carry a balance forward as if observed.
2. **Record setup.** Confirm/create the `Debt` (app or `create_debt`), then add
   each dated balance (`create_debt_balance` / debt balances route).
3. **Payment rule (app/API panel on the debt).** Two modes:
   - *Anchored:* two bracketing dated balances define a window;
     principal `P = B(a₁) − B(a₂)`, interest `I = payments − P`, split per
     payment by declining-balance shares (residual cent to the last payment).
   - *Fixed:* owner-entered principal/interest per payment. **Without two
     bracketing anchors, only fixed splits are allowed** — the anchored preview
     refuses the window.
4. **Preview** with `preview_debt_payment_splits`: window totals must reconcile
   (payments = principal + interest); `EXTRA_OR_ODD_PAYMENT` flags odd payments;
   December gets a proposed 1098 true-up. Refusals (lease payees,
   `LEASE_IN_LOAN_PRINCIPAL` hits) are stopping points, not warnings to bypass.
5. **Apply = propose → approve.** `propose_debt_payment_splits` stores a batch
   (writes no ledger rows); owner approves in the browser review page, or via
   MCP resolve only with `MCP_DIRECT_APPROVAL_ENABLED=1` and explicit
   in-conversation confirmation. Applying writes split lines; parent totals
   never change.
6. **1098 interest.** Owner-entered per-year `interest1098` entries; the
   true-up adjusts December's proposed interest, it never rewrites lender facts.
7. **Incomplete/missing statement → defer that window.** Options in order:
   fixed owner-entered splits for known payments, or leave payments unsplit
   until anchors arrive. Never fabricate an anchor from a payment amount.
8. **Verify (closes Checkpoint C exit).** Attended propose → approve →
   read-back on the real debt: `get_transaction_splits` shows principal/interest
   lines summing to each payment; `preview_1099_readiness` excludes
   `LOAN_PRINCIPAL` lines. Record the round-trip in the session record.

## §3 Vendor / W-9 documents

1. **Stage** W-9s (and any vendor docs) per §0. Store each as a
   `VendorDocument` on the vendor (documents route) — evidence only; document
   names/URLs are never exposed via MCP.
2. **Create the vendor in the app** (`/vendors`; there is deliberately no MCP
   create-vendor). Set name and, from the W-9: entity classification
   (individual/LLC/partnership/S-Corp/C-Corp/exempt/government), attorney flag,
   mailing address exactly as shown. Unknown stays `UNKNOWN` until the W-9 says
   otherwise — attorneys are always listed, C/S corps and exempt/government are
   exempt (preparer confirms edge cases).
3. **TIN — gated step.** Only after the Neon credential rotation (§0 gate):
   owner enters the TIN in the app vendor tax section (sealed storage,
   last-4 display; a legacy plaintext value seals on save). **Never** send a TIN
   through MCP/chat/email into this workflow: `update_vendor_tax_profile` has
   no TIN field by construction, and reads return `tinStatus`
   (`PRESENT`/`MISSING`) only.
4. **Link payees** to vendors (`link_payee_to_vendor`, owner-stated; `null`
   unlinks) so 1099 candidates resolve vendor-side; discover IDs with
   `list_vendors` / `get_vendor` and `list_payees` (now returns `vendorId`).
   Resolve every `UNLINKED_PAYEE_REVIEW` row at/above threshold this way.
5. **Tag the payment rails.**
   - Category `is1099Trackable`: `update_category` (create leaves `false`;
     locked-period classification changes must be confirmed in the app).
   - Vendor `is1099Trackable` + classification/attorney/address:
     `update_vendor_tax_profile`.
   - Payee `networkDisposition`: `update_payee` sets `REPORTABLE` or `NETWORK`
     (`null` = infer). Card/debit/network payments are excluded into
     `excludedNetworkCents` either way; Zelle/ACH/check/cash stay reportable
     unless a payee override says `NETWORK`.
6. **Missing W-9 pieces are a worklist, not a blocker for other batches.**
   `preview_1099_readiness` statuses `MISSING_W9`, `MISSING_TIN`,
   `MISSING_ADDRESS`, `UNKNOWN_CLASSIFICATION` name exactly what to re-request.
   Do not copy a TIN/address from a document into any tool except the app form.
7. **Verify.** Re-run `preview_1099_readiness`: linked rows flip from payee
   keys to vendor keys with no total change; at/above-threshold rows show a
   concrete status; spot-check the largest candidates — no goods, rent,
   utilities, card/app payments among them (PRD metric 7). Copy on every
   surface remains "potentially reportable — the preparer determines".

## §4 Receipts (manual today; email-in gated)

**Available now (manual upload).** `/receipts` upload (image/PDF): extraction
via vision/file-parser, dedupe by sha256 `originalHash` per owner (re-uploading
the same file returns the existing receipt — verified path), match suggestions
to transactions for owner confirmation. Existing prod receipts are all
`UPLOAD` source. Use this on arrival day for paper/photo receipts.

**Email-in — do not depend on it until H1 is done.** `INBOUND_RECEIPTS_ENABLED`
is off in prod (webhook refuses, alias/inbox 404, catalog unchanged). Go-live
checklist (owner approvals + Fly secrets each need explicit go):
Resend receiving enabled + MX for `inbound.backoffice.cv`;
`RESEND_INBOUND_WEBHOOK_SECRET` set; verified Clerk sender addresses;
private-storage confirmation (originals private, time-limited links, never
public URLs). Only then enable the flag.

Once enabled, the safe behavior to rely on: Svix signature verified (bad → 401);
dedupe on provider email id and file hash (retries are safe); ≤5 attachments
× ≤10MB, PDF/JPEG/PNG/WebP only; ≤50 emails/day per alias; **nothing from an
email creates vendors, payment details, or ledger rows**; invoice-shaped mail
becomes a draft bill only when the vendor already exists; HIGH-confidence
auto-link only for `OWNER_VERIFIED` senders, everyone else gets suggestions in
the inbox panel for owner review.

**Incomplete/duplicate handling (both paths).** Duplicate file → existing
receipt, no second row. Oversized/unsupported attachment → rejected visibly.
Unverified sender → suggestion only. Gmail forwarding confirmations are shown,
never auto-confirmed. Verify by `list_receipts` source (`UPLOAD` vs `EMAIL`
once enabled) and spot-checking one linked transaction per batch.

## §5 Freeze / workbook / handoff (after batches are applied + reviewed)

1. **Tax close (TY2026).** No 2026 close exists yet (prod has a 2025 DRAFT).
   Create the 2026 close scoped to the correct accounts, then work
   `preview_tax_close` / `get_tax_close_workflow` nextActions in priority order
   (statement coverage first — name the priority account + months). Allocations:
   bulk preview → batch → owner resolve (browser, or MCP under direct-approval
   with confirmation). Freeze with `freeze_tax_close` → immutable draft
   workpaper snapshot; final approval is app-only. A frozen snapshot never
   changes when the ledger later changes.
2. **Accountant workbook.** `preview_finance_export` for totals/coverage, then
   the owner downloads the XLSX from the app (raw Transactions tab + Category by
   Month / Project by Category / Project by Month pivots + Summary/Coverage/
   Exceptions). The agent never fetches or forwards the file. Workbook numbers
   are supporting material, not a reconciliation or a filing figure.
3. **1099 readiness.** `preview_1099_readiness({taxYear: 2026})` by
   **2027-01-15** (threshold $2,000, `≥`; 2025 was $600). Work every
   at/above-threshold row to a reviewed status with the preparer; export CSV is
   an app-only download. Forms due **2027-02-01**, filed **externally** by
   owner/preparer — the app never files or sends anything.
4. **Parity spot-check before relying on any of it.** `summarize_transactions`,
   accountant export, and statements agree per currency; split parents expand
   exactly once everywhere; re-run the §0 step-5 delta accounting per batch.

## §6 Exception quick table

| Symptom | Where it shows | Action | Never |
|---|---|---|---|
| Statement totals ≠ parsed totals | upload reconciliation warning | Fix mapping/export; re-preview | Apply and "check later" |
| Parse errors on a PDF statement | `/api/upload/pdf` error (with cause) | Re-export clearer PDF; retry | Hand-type rows as fact |
| Unexpected skipped rows on import | skipped/duplicate count | Compare period overlap + mapping; document expected duplicates | Force-import duplicates |
| Ambiguous memo repair | flagged rows in preview | Owner decides per row | Guess the repair |
| Both debit+credit populated | split-amount flag | Owner picks/corrects source export | Add/subtract the sides |
| Missing month/account coverage | statement-period coverage | Import the missing file first; preview stays partial | Freeze a partial year as final |
| No two debt anchors | anchored preview refusal | Fixed owner-entered splits, or defer window | Invent/interpolate a balance |
| Odd/extra debt payment | `EXTRA_OR_ODD_PAYMENT` flag | Owner confirms treatment before propose | Smooth it into principal |
| Missing W-9/TIN/address | 1099 `MISSING_*` statuses | Re-request doc; app-only TIN entry after rotation | Paste TIN into MCP/chat |
| Unlinked payee ≥ threshold | `UNLINKED_PAYEE_REVIEW` | Link to vendor (§3 step 4) | Leave silent or guess the vendor |
| Duplicate receipt/email | dedupe returns existing | Confirm it's the same file/email, move on | Create a second receipt row |
| Oversized/wrong-type attachment | receipt reject | Re-send as supported PDF/image ≤ limits | Bypass the limit |

## §7 Per-arrival-day checklist

1. Snapshot baselines: `summarize_transactions` (owner, all currencies),
   `preview_1099_readiness` for the arrival year, `list_vendors`,
   `list_bills`, debt list. (2026-12-10 baseline above is the starting point.)
2. Stage today's files (§0 naming). Confirm destination account/project per batch.
3. Preview each batch (§1–§4); owner reviews exceptions (§6).
4. Apply batch-by-batch; verify deltas immediately (§0 step 5).
5. Work visible queues the same day: uncategorized rows, unlinked payees,
   `MISSING_*` 1099 statuses, receipt suggestions, debt-preview flags.
6. Record the day in a session record (batches, numbers, decisions, deltas);
   commit locally. Push/deploy only on explicit owner go.
7. Freeze (§5) only when coverage for the period is complete — December 2026
   after month-end, 1099 reliance only after owner/preparer review by 2027-01-15.

## §8 Open gates before the first real batch

- **Neon credential rotation** — before any TIN entry (§3). Owner action.
- **Email-in H1** — before relying on emailed receipts (§4). Owner decision +
  Fly secret approval.
- **Destination confirmation** — owner's accounts/projects for Dad's books,
  confirmed per batch (§0).
- **December completeness** — Dec 2026 files after month-end (§1, §5).
- **Preparer review (H5)** — before relying on the 1099 report for filing (§5).
