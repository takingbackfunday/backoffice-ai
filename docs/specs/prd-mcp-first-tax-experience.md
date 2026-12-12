# PRD: MCP-First Tax Experience & Close Completion

**Status:** Phases A–C implemented and flagged on (2026-12-12); further TY2025 real-data completion waived by owner decision (see [`docs/c2-release-review.md`](../c2-release-review.md)) · rev. 1, 2026-12-11 · **Users:** Solo business / rental property owner — specifically designed for an elderly, financially sharp owner who prefers guided conversation over clicking through accounting screens (primary benchmark: GMAS Properties — 15 properties, 26 USD accounts, 1,101 transactions in TY2025, TX + PR footprint), plus their CPA as downstream consumer · **Assistant:** AI agent via Backoffice MCP · **Companion:** [SDD](./sdd-mcp-first-tax-experience.md) · **Siblings:** [Tax-Year Close Proposal](../proposals/prd-rental-tax-close.md) (`TC-`), [Interim Financial Statements PRD](./prd-interim-financial-statements.md) (`FS-`), [Accounting Depth & Close Velocity PRD](./prd-accounting-depth-and-close-velocity.md) (`AD-`), [MCP Product Parity](../mcp-product-parity.md)

Requirement IDs (`MX-R1.1` …) are local to this PRD. Sibling requirements are cited with their prefix.

---

## 1. Problem

Backoffice's accounting engine refuses to fabricate Schedule E numbers, ties its integer-cent cash bridge, and flags common tax-classification traps.

However, a live read-only UX audit of the active Backoffice MCP against the real TY2025 dataset (2026-12-11) shows that **an MCP-first user cannot actually finish their tax prep in conversation**. Worse, the current responses overwhelm and discourage a sharp, elderly owner whose transactions are already imported and categorized.

### Verified gaps from the live TY2025 MCP audit

| Observed in live MCP (2026-12-11) | Impact on an elderly, smart businessperson | Root cause |
|---|---|---|
| **0 of 1,101** transactions are uncategorized, yet `preview_tax_close` opens with **`$0` income, `$0` expenses, `900` unresolved items, `1,213` pending blockers**. | Feels broken and demoralizing: *"I already categorized everything—why does it say $0 and 1,213 tasks?"* | Close allocations are a second layer on top of categories; `filingOwner` is `null`; 722 rows sit in `Business` (`UNATTRIBUTED`). Passing an `ownerMap` alone jumps selectable bulk rows from **69 → 432**, but nothing surfaces that upside. |
| Close `cmx3i2qiw0000gmq2q3g47wzb` has `filingOwner: null` and all **26 accounts** (3 with 0 rows, 10 Wells Fargo accounts with 1 row each) → **312 unverified statement periods**. | Forced to choose between uploading 312 monthly PDFs in a web app or deleting the close (and its frozen snapshot) to start over. | **No `update_tax_close` tool** and **no MCP statement attestation / zero-activity confirmation path**. |
| `preview_1099_readiness` flags **7 contractors ≥ $600 (`$14,597.75`)** as `UNLINKED_PAYEE_REVIEW`; `list_vendors` returns **`0` vendors**. | Hard dead-end in chat: the assistant identifies all 7 contractors, then says *"sorry, go create them in the web app first."* | **No `create_vendor` tool** (only `list_vendors`, `get_vendor`, `link_payee_to_vendor`, `update_vendor_tax_profile`). |
| `suggest_property_attribution` returns **100 high-confidence fixes**; `preview_categorization_rule` previews fixing **50 mileage rows** or **12 lease rows**. | Requires **200 sequential tool calls** to move 100 rows (`preview` + `apply` one-by-one) and **50+ individual edits** to re-categorize mileage/lease rows. | C2 change-set tools (`propose_property_attribution`, `propose_transaction_change_set`) are built but **dark in prod** (`MCP_FINANCE_CHANGE_SETS_ENABLED` unset; `changeSetOrigin()` also requires a valid `MCP_RESOURCE_URL`); even when on, `propose_transaction_change_set` caps at 25 rows and has no rule-to-proposal bridge. |
| `get_finance_export`'s `excludingCategorizedTransfers` excludes only 57 `Account transfer` rows, leaving **176 `Credit card payment` rows (`$73,990.49` inflow / `$75,515.43` outflow)** inside totals. | Smart owner checks totals in their head, sees `$209,935` inflows instead of `~$136k`, and loses trust in the numbers. | `isCategorizedTransfer()` in `finance-report.ts` checks `label === 'account transfer'` only. |
| `preview_tax_close` reports `movementReview.proposedCount: 0` (100 pairs already matched), while `propose_close_movements` still returns **100 proposed matches**. | Agent loops or asks the owner to re-confirm 100 already-matched transfers. | `proposeCloseMovements()` does not exclude legs already present in `MovementMatch`. |
| `list_tax_warnings` emits **93 flat rows**, placing **12 separate warnings for `$0.01–$0.07` of bank interest (`$0.47` total)** at the same `warning` severity as **`$25,873.69` of unattributed property tax** and **`$8,975.88` of lease-as-principal**. | Wastes the owner's attention on pennies; buries five-figure tax savings in noise. | No grouping by warning code and no dollar-materiality ranking. |
| `get_tax_intake` asks 11 dense, multi-part CPA prompts (3 at once ≈ 12 sub-questions) and silently truncates at 25 accounts (`accountsTruncated: true`, dropping `WF Credit X5078`). | Feels like an IRS interrogation rather than a calm conversation; drops account #26 silently. | `SAMPLE_LIMIT = 25` and unsplit questionnaire copy in `tax-intake-policy.ts`. |
| `list_close_transactions` caps at 500 of 1,101 rows with **no `offset`/`page`**; `list_accounts` returns `lastImportAt: null` on all 26 accounts despite 101 `ImportBatch` rows (re-verified live 2026-12-11); duplicate payees (`Ownwell`/`OWNWELL`, `Ewing Subaru`/`EWING SUBARU OF PLANO`) fragment totals; `deepLink`/`downloadPath` omit the app origin. | Older half of the year (Jan–Jun) is unreachable via close listing; accounts look un-imported; contractor totals split across duplicate payees; chat links aren't clickable. | Missing pagination, `lastImportAt` never backfilled for batches imported before the 2026-10-08 sync fix, no `merge_payees` tool, relative-only paths. |

**Goal:** Enable an elderly, financially savvy owner to start with a raw categorized year and reach a **CPA-ready draft handoff entirely through natural MCP conversation**—with clear plain-English pacing, trustworthy numbers, materiality-first prioritization, and zero unnecessary web-app ejections—while keeping every existing accounting, privacy, and human-sign-off invariant intact.

---

## 2. Non-goals & Preserved Invariants

1. **No weakening of accounting truth:** Raw `Transaction.amount` remains immutable; integer-cent bridges must tie to the cent; Backoffice never invents balances, plugs differences, or presents draft/projected numbers as filed return figures.
2. **TINs and sensitive documents stay app-only:** MCP tools never accept, store, or return TIN digits, bank credentials, or raw W-9 files. `create_vendor` has no TIN field by construction.
3. **Final sign-off, issuing, period unlocking, and filing remain human-only in the app:** `freeze_tax_close(isDraft: false)`, `PeriodLock` unlocking, statement issuing, and tax filing remain strictly attended browser actions.
4. **No silent bulk writes:** Every multi-row change follows the existing prepare-and-approve contract (explicit preview → stored proposal with fingerprint/CAS + expiry + idempotency → owner confirmation via MCP direct approval when `MCP_DIRECT_APPROVAL_ENABLED=1` or browser review).
5. **No live bank feeds or multi-user CPA portals:** Out of scope (unchanged from `AD-` §2).

---

## 3. Requirements

### Track M1 — Close MCP End-to-End Dead-Ends & Fix Trust Bugs (P0)

*"Let the owner actually fix what the assistant finds, and make every number agree across tools."*

| Req | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **MX-R1.1** | P0 | **Edit an existing tax close (`update_tax_close`).** Allow updating `filingOwner`, optional per-property `propertyOwners` defaults, `workspaceId`, and `accountIds` on an owned `DRAFT` or `NEEDS_REVIEW` close without deleting it or its frozen snapshots. | Adding accounts seeds `UNVERIFIED` periods for those accounts; removing accounts deletes only `UNVERIFIED` empty periods for removed accounts and **refuses (`409`)** if any removed account has `RECONCILED` periods, active `AllocationSet` rows, or `MovementMatch` rows (naming the exact blockers). Uses optimistic concurrency (`expectedUpdatedAt`). Changing `workspaceId` respects the same guard discipline: refused (`409`, naming the count) while any active `AllocationSet` exists, so in-flight allocation work is never silently orphaned outside the new scope. Respects `PeriodLock` and rejects writes on finalized closes. |
| **MX-R1.2** | P0 | **Create vendors via MCP (`create_vendor`).** Allow creating an owned `Vendor` (name, optional `taxClassification`, `isAttorney`, `is1099Trackable`, `mailingAddress`, `specialty`, `notes`) and optionally linking an owned `payeeId` atomically (`linkPayeeId`). | Explicitly omits `taxId` and `taxIdCipher` from input and output schemas (`tinStatus` returns `'MISSING'`). Rejects duplicate case-insensitive vendor names unless `allowDuplicateName: true` is passed, preventing accidental duplicates. Immediately unblocks `preview_1099_readiness` from `UNLINKED_PAYEE_REVIEW` → `MISSING_TIN` / `MISSING_ADDRESS` / `EXEMPT`. |
| **MX-R1.3** | P0 | **Bulk cleanup parity (C2 activation + rule-to-change-set).** (a) Enable `MCP_FINANCE_CHANGE_SETS_ENABLED=1` in production (the already-required valid `MCP_RESOURCE_URL` supplies the origin) so `propose_property_attribution` and `propose_transaction_change_set` are live alongside `suggest_property_attribution`, subject to the C2 release gates in `docs/c2-release-review.md` (retention/erasure setup + designated test-account verification). (b) Raise `propose_transaction_change_set` cap from 25 → 200 rows (matching `propose_property_attribution`) and add `propose_categorization_rule_change_set` so any rule previewed with `preview_categorization_rule` can be proposed and applied in one reviewed batch. | On the 2025 dataset, all 100 high-confidence property attributions can be proposed and applied in **1 batch** (not 200 calls), and all 50 `STANDARD_MILEAGE_CASH_ROW` or 12 `LEASE_IN_LOAN_PRINCIPAL` rows can be re-categorized in **1 batch**. Respects `PeriodLock`, skips split rows (reporting them as exceptions), and uses the exact `LedgerChangeSet` CAS/fingerprint/expiry/idempotency pipeline. |
| **MX-R1.4** | P0 | **Fix transfer/card-payment export inflation & movement contradiction.** (a) In `get_finance_export` / `preview_finance_export`, add `excludingTransfersAndSettlements` as an additive sibling rollup (excluding `Account transfer` and `Credit card payment` by resolved category label, alongside existing `all` and `excludingCategorizedTransfers` untouched for backward compatibility, with both rollups clearly labelled in the warning string). (b) Make `propose_close_movements` exclude already-matched legs by default (`includeMatched?: boolean`, default `false`). (c) Backfill `Account.lastImportAt` from latest `ImportBatch.createdAt` (the sole commit funnel `/api/transactions/import` already sets it since 2026-10-08 — `/api/upload` and `/api/upload/pdf` are parse/preview only and bank-import captures land through the same funnel — so remaining work is the backfill plus a regression test; any nulls on audited accounts predate that fix). | On TY2025: (a) `excludingTransfersAndSettlements` removes both the 57 `Account transfer` rows and the 176 `Credit card payment` rows (`~$74k`), so inflows reflect true external receipts (`~$136k`, not `$209.9k`). (b) `propose_close_movements` returns `0` matches when all 100 pairs are already saved—matching `preview_tax_close.movementReview.proposedCount`. (c) `list_accounts` and export coverage show accurate `lastImportAt` timestamps. |

---

### Track M2 — Eliminate the "312 Statements" & "$0 / 900 Unresolved" Walls (P0/P1)

*"Respect the work the owner already did, and stop demanding 312 PDFs for dormant accounts."*

| Req | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **MX-R2.1** | P0 | **Pre-close account & workspace scope triage (`triage_tax_close_scope`).** Read-only helper for a tax year that classifies all owned accounts into `active` (≥5 rows), `low_activity` (1–4 rows, with date/amount preview so fixtures/sub-cards jump out), and `zero_activity` (0 rows), and surfaces workspace hygiene clues (e.g., `UNATTRIBUTED` catch-alls with high volume, inactive/test-named projects). | On TY2025, immediately separates the 13 active accounts from the 10 single-row Wells Fargo accounts and 3 zero-row accounts, letting the owner confirm an intentional close scope (e.g., 13 active accounts = 156 months instead of 312) before or via `update_tax_close`. |
| **MX-R2.2** | P1 | **Owner-attested statement periods via MCP (`attest_statement_period`, `bulk_attest_zero_activity_periods`).** Allow the owner to confirm in conversation either: (a) an account-month had zero activity / was closed (`ZERO_ACTIVITY_ATTESTED`), or (b) opening & closing balances read directly from their statement (`BALANCE_ATTESTED`), with an explicit `attestationNote` and provenance (`OWNER_ATTESTED`). | Attested periods move from `UNVERIFIED` to a distinct status **`OWNER_ATTESTED`**—**never** `RECONCILED` (which remains reserved for uploaded/line-matched bank statements). Balance attestations verify `opening + ledgerActivity === closing` to the cent; if off, status becomes `MISMATCHED` with the exact cent delta instead of silently passing. `preview_tax_close`, `get_tax_close_workflow`, and CPA exports explicitly disclose counts of `reconciled` vs `owner_attested` vs `unverified` periods. Draft handoff readiness treats `reconciled + owner_attested` as covered while final app-only sign-off displays an explicit attestation disclosure. |
| **MX-R2.3** | P0 | **Projected candidate preview alongside confirmed totals.** Extend `preview_tax_close` and `get_tax_close_workflow` with a read-only `projectedSummary` derived from existing ledger categories & projects (reusing `previewBulkAllocation` logic), clearly separated from `candidateTaxLines` and stamped `confirmed: false`. | When a close has `$0` confirmed candidate lines but categorized ledger rows exist, the response includes: projected rent income, projected deductible expenses, `readyToAllocateNowCount` (rows ready for bulk allocation immediately), `unlockableWithFilingOwnerCount` (e.g., 432 rows on TY2025 once an owner name is set), and `blockedByAttributionCount` (rows still on `UNATTRIBUTED` projects). Never merges projected figures into `candidateTaxLines` or frozen snapshots. |

---

### Track M3 — Elderly-Friendly Signal-to-Noise & Conversational Pacing (P1)

*"Talk like a trusted CPA across the kitchen table, not a raw database dump."*

| Req | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **MX-R3.1** | P1 | **Materiality-grouped tax warnings.** Add `grouped?: boolean` (default `true` for MCP reads, `false` preserves legacy flat rows) and an optional `code` filter (either mode) to `list_tax_warnings`, plus grouped embedded `taxWarnings` in `preview_tax_close` / `get_tax_close_workflow`. The `code` filter is the conversational drill-down: the agent presents the ranked groups, the owner picks one, and a single follow-up call with `grouped: false, code: '<CODE>'` returns just that group's rows — human-in-the-loop pacing with no confirmation dialogs and no unprompted row dumps. Group warnings by `code` + `currency`, sort by `abs(totalCents)` descending, and attach a materiality tier: `HIGH` (`≥ $1,000`), `MEDIUM` (`$50–$999.99`), `DE_MINIMIS` (`< $50`). | On TY2025, 93 flat warning rows collapse into **8 grouped findings** ranked by dollar impact: #1 `PROPERTY_TAX_TIMING` (`$81,542.45`, info), #2 `PROPERTY_TAX_UNATTRIBUTED` (`$25,873.69`, HIGH), #3 `LEASE_IN_LOAN_PRINCIPAL` (`$8,975.88`, HIGH), #4 `DEPOSIT_EQUALS_RENT_MULTIPLE` (`$6,980.00`, HIGH), #5 `RENT_IN_DEPOSIT` (`$3,800.00`, HIGH), #6 `NET_RENT_RECEIPT` (`$3,205.00`, HIGH), #7 `STANDARD_MILEAGE_CASH_ROW` (`$2,191.34`, HIGH), #8 `INTEREST_AS_RENT` (`$0.47`, **DE_MINIMIS**). Each group returns `transactionCount`, `totalCents`, `sampleTransactionIds` (up to 10), and `hasMoreTransactions`. |
| **MX-R3.2** | P1 | **Plain-English, single-topic tax intake + clue-triggered follow-ups.** Rewrite `tax-intake-policy.ts` question copy into short, jargon-free single-topic questions (1–2 sentences max), return **2** `nextQuestions` at a time (down from 3 mega-prompts), and surface targeted conditional follow-ups when ledger clues warrant them (e.g., Puerto Rico / US territory / multi-state prompt when account names or memos indicate PR/multi-jurisdiction activity, while still never inferring residence or filing duty). | Every question in `get_tax_intake` is ≤ 220 characters and asks one coherent decision. Existing `dimension` keys and `TaxIntakeProfile.answers` JSON shape remain 100% backward-compatible. |
| **MX-R3.3** | P1 | **Absolute app links when origin is configured.** Alongside every relative `reviewPath`, `deepLink`, and `downloadPath`, include an optional `appUrl` resolved from `NEXT_PUBLIC_APP_URL`, falling back to the origin of `MCP_RESOURCE_URL` (already required by the MCP endpoint) (no credentials or tokens embedded). | MCP clients can render one-click links to the Backoffice app review/download pages while keeping the existing relative fields intact for backward compatibility. |

---

### Track M4 — Pagination, Scale & Payee Hygiene (P2)

*"No silent data drop-offs and no fragmented vendor totals."*

| Req | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **MX-R4.1** | P2 | **Complete pagination for close reads.** Add `offset`, `limit` (default 100, max 500), `totalCount`, `nextOffset`, and deterministic ordering (`date DESC, id DESC`) to `list_close_transactions`, plus optional filter `allocationState?: 'all' \| 'allocated' \| 'unresolved'`. Add `list_close_unresolved_items` (or `unresolvedOffset`/`unresolvedLimit` on `preview_tax_close`) so all 900+ unresolved rows are reachable. | On TY2025 (1,101 rows), paging through `list_close_transactions` returns all 1,101 unique rows with zero duplicates and zero gaps; filtering `allocationState: 'allocated'` finds the Jan 1 allocated row immediately. |
| **MX-R4.2** | P2 | **Eliminate silent 25-account truncation in `get_tax_intake`.** Raise `SAMPLE_LIMIT` from 25 → 100 for accounts and projects in `get_tax_intake` (keeping `accountsTruncated` / `projectsTruncated` accurate if an owner exceeds 100). | On TY2025 (26 accounts, 20 projects), `accountsTruncated` is `false` and all 26 accounts—including `WF Credit X5078`—appear in `observations.accounts`. |
| **MX-R4.3** | P2 | **Merge duplicate payees (`preview_payee_merge`, `apply_payee_merge`).** Allow merging 1–10 duplicate source payees into a single target payee (re-pointing `Transaction.payeeId`, preserving `Vendor` link if target lacks one, and deleting source payees inside one `$transaction`). | Preview shows affected transaction counts, date range, and 1099 impact before writing. Respects `PeriodLock`? **Note:** payee merge updates `Transaction.payeeId` on historical rows—must check `PeriodLock` (reject if any source transaction is in a locked period, naming count and earliest date) and require explicit confirmation + idempotency key; the apply stores a `PayeeMergeReceipt` (unique per owner + idempotency key) in the same transaction as the merge, which serves as both the replay record (a retry returns the stored receipt instead of re-merging) and the audit trail. Merging `OWNWELL` → `Ownwell` consolidates their 1099/expense totals immediately. |

---

## 4. Human-in-the-Loop Governance

Preserves the three-tier contract from `AD-` §4 (including the 2026-12-06 `MCP_DIRECT_APPROVAL_ENABLED=1` amendment):

| Tier | Capabilities in this PRD | Rule |
|---|---|---|
| **Automatic (read-only)** | `triage_tax_close_scope`, `projectedSummary`, materiality-grouped `list_tax_warnings`, `excludingTransfersAndSettlements`, filtered `propose_close_movements`, paginated `list_close_transactions`, `preview_payee_merge` | Pure TypeScript, integer cents, zero writes |
| **Owner-stated direct write (MCP `finance:write`)** | `update_tax_close`, `create_vendor`, `attest_statement_period`, `bulk_attest_zero_activity_periods` | Confirm exact scope/values with owner in conversation; CAS (`expectedUpdatedAt`) and/or idempotency key enforced; recorded with `OWNER_ATTESTED` provenance where applicable |
| **Prepare and approve (batch)** | `propose_property_attribution` (live via `MCP_FINANCE_CHANGE_SETS_ENABLED=1`), `propose_transaction_change_set` (up to 200 rows), `propose_categorization_rule_change_set`, `apply_payee_merge` | Stored proposal with row fingerprints, expiry, and `reviewVersion`; resolvable in browser or via MCP when `MCP_DIRECT_APPROVAL_ENABLED=1` after explicit owner confirmation |
| **Human-only (app-only, attended)** | TIN entry/storage, W-9 document upload, final tax-close sign-off (`isDraft: false`), statement issuing, `PeriodLock` unlock | Unreachable from MCP by construction |

---

## 5. Phased Delivery

| Phase | Scope | DDL? | Unlocks |
|---|---|---|---|
| **Phase A — Zero-DDL Fixes & Dark-Flag Activation** | `MX-R1.3(a)` (enable `MCP_FINANCE_CHANGE_SETS_ENABLED=1`), `MX-R1.4` (export card-payment rollup, movement filter, `lastImportAt` backfill), `MX-R2.1` (`triage_tax_close_scope`), `MX-R2.3` (`projectedSummary`), `MX-R3.1` (grouped/materiality warnings), `MX-R3.2` (plain-English intake), `MX-R3.3` (`appUrl`), `MX-R4.1`–`R4.2` (pagination + 100-item intake cap) | None | Eliminates every misleading number, restores C2 bulk property attribution in prod, makes intake & warnings calm and legible |
| **Phase B — End-to-End MCP Completion** | `MX-R1.1` (`update_tax_close`), `MX-R1.2` (`create_vendor`), `MX-R1.3(b)` (`propose_categorization_rule_change_set` + 200-row cap) | Optional additive `TaxClose.propertyOwners Json?` | Full 1099 vendor setup, close scope/owner edits, and one-batch rule cleanups entirely via MCP |
| **Phase C — Statement Attestation & Payee Merge** | `MX-R2.2` (`OWNER_ATTESTED` periods + MCP attestation tools), `MX-R4.3` (`preview_payee_merge` / `apply_payee_merge`) | Additive DDL (`StatementPeriodStatus` enum value + attestation metadata columns) | Solves the 312-statement wall honestly and cleans duplicate payees without leaving MCP |

---

## 6. Success Metrics (Measured on GMAS TY2025 Baseline)

1. **Zero forced app ejections during draft prep:** A user starting from categorized 2025 transactions can complete intake, scope triage, property attribution (100 rows), rule re-categorization (50 mileage + 12 lease rows), bulk allocation (432+ rows), 1099 vendor linking (7 contractors), and zero-activity/statement attestation **100% via MCP**, leaving only TIN entry and final sign-off in the app.
2. **Tool-call reduction:** Clearing the 100 property attributions + 50 mileage rows + 12 lease rows drops from **≥ 262 sequential write calls** to **3 reviewed batch proposals**.
3. **Warning noise reduction:** `list_tax_warnings` on TY2025 drops from **93 flat items** to **8 materiality-ranked groups**, with `$0.47` interest visually demoted to `DE_MINIMIS`.
4. **Number consistency:** `propose_close_movements` matches `preview_tax_close.movementReview.proposedCount` (`0` when 100 pairs are applied), and `get_finance_export` surfaces transfer- and card-payment-free inflows within `$0.00` of ledger arithmetic (eliminating the `$73,990.49` credit-card-payment inflation).
5. **Zero silent truncations:** All 26 accounts appear in `get_tax_intake` and all 1,101 close transactions are reachable via `list_close_transactions`.

---

## 7. Open Questions

1. **Attested periods at final app sign-off:** Should `OWNER_ATTESTED` periods satisfy final tax-close sign-off with a prominent CPA disclosure (*"X months statement-reconciled, Y months owner-attested"*), or require an explicit checkbox acknowledgement ("I confirm these owner-attested months are accurate for my preparer") at sign-off? *Recommendation: require an explicit checkbox acknowledgement on the final sign-off screen—high honesty, zero dead-end.*
2. **Non-rental business activity in a mixed owner portfolio:** GMAS has rental properties plus a `Business` project and Puerto Rico activity (`Banco PR X9982`). Should `update_tax_close` / `triage_tax_close_scope` explicitly flag non-rental or multi-jurisdiction accounts for separate Schedule C / Hacienda review without adding full Schedule C close machinery in this PRD? *Recommendation: yes—surface as explicit scoping flags in `triage_tax_close_scope` and `get_tax_intake`, deferring Schedule C close engine to a separate PRD.*
3. **`get_finance_export` backward compatibility:** Keep `excludingCategorizedTransfers` untouched and add a sibling `excludingTransfersAndSettlements` field on each currency rollup (additive, non-breaking), plus update the warning string so callers immediately see the distinction.
