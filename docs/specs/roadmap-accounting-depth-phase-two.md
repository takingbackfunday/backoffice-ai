# Roadmap: Accounting Depth Phase 2 — Splits, Bills/Email-in & 1099

**Status:** Approved for execution (2026-12-07) — development starts at Checkpoint A; schema pushes, deploys and flag enablement still need their per-step owner approvals · **Companions:** [PRD](./prd-accounting-depth-and-close-velocity.md) §3 Phase 2 (Tracks F–H), §5 · [SDD](./sdd-accounting-depth-and-close-velocity.md) §2.2, §3.9–3.13, §4–6 · **Repo:** `~/backoffice-ai` · **Flags:** `LEDGER_SPLITS_ENABLED`, `INBOUND_RECEIPTS_ENABLED`, `TAX_1099_ENABLED` (code defaults off; prod verified 2026-12-09/10: splits + 1099 on, inbound still off)

This roadmap slices Phase 2 into **six engineering checkpoints (A–F)** and **five human gates (H1–H5)**: everyday splits and debt payment splits (R6.1–R6.2), direct bills and email-in capture (R7.1–R7.2), and 1099-NEC readiness (R8.1). A checkpoint exits only when its release gates are green locally and its diff is reviewable on its own. Each track ships independently: the PRD's three flags enable one at a time once a track's checkpoints pass (SDD §6: "Each phase must pass all of its gates before its flag is enabled for the owner"), its review gate (H5) follows enablement, and R7.1 (direct bills) has no separate flag — it rides the enablement deploy (PRD §5).

**The one hard date:** R8.1 must be usable by **2027-01-15** for TY2026 forms due **2027-02-01**. It depends only on Checkpoint A and the owner data track, and ships alone if Phase 2 slips (PRD §5). Deferred and out of scope: R6.3 (escrow), R7.3 (`/capture`), R8.2 (W-9 portal) — and Phase 3 (Tracks I–J) stays proposed.

**Current state (2026-12-06):** Phase 1 is shipped (v329); Phase 2 is greenfield on top of it — no splits model, bills still require a work order, there is no inbound parsing, no 1099 report, and the three Phase 2 flags do not exist in code yet.

**Current focus (2026-12-09, owner correction — supersedes the "next = owner data" sequencing in §6 and the tracker below): the goal right now is development, not adding Dad's real data.** His 2026 records/documents arrive in about a week. Until then: **no** prod import of real 2026 transactions, payee→vendor links, W-9/TIN details or debt statement balances as the next task. The immediate build goal is a **container ready for whatever arrives** — intake/preview/validation paths proven on synthetic fixtures, ambiguous material landing in visible worklists (never silently written), and the splits/debt/1099 panels browser-verified. On arrival the sequence is staged intake → preview → owner review → apply → H5; the 2027-01-15 / 2027-02-01 dates stay hard downstream gates, not a reason to enter unreviewed data early. Rotation-before-TIN and all approval gates are unchanged. Track D was pulled into container scope by owner decision 2026-12-09 (supersedes the 2026-12-08 deferral; recorded in the 2026-12-09 handover) — build/prove on fixtures now, prod schema steps and flag enablement still need their own per-step approvals. *(Update 2026-12-10: container proven via the MCP pass + 1099 parity ship (see [MCP pass record](../archive/mcp-pass-record-2026-12-10.md)); arrival runbook drafted ([docs/arrival-runbook.md](../arrival-runbook.md)); browser drawer/modal proofs and real-data H5 remain.)*

This plan does not by itself authorize any migration, deploy, or flag change — every schema step, deploy and flag enablement below records the explicit owner approval it needs.

## 1. Standing rules

| # | Rule | Source |
|---|---|---|
| 1 | Commit locally during development. **Never `git push`, deploy, or `fly deploy` without explicit owner approval** — pushing `main` deploys via GitHub Actions. Verify any approved deploy with `gh run list`; do not use `fly logs`. | CLAUDE.md; session rules |
| 2 | **Node 20 everywhere.** No Node 21+ APIs (`Map.groupBy`, `Object.groupBy`, `Promise.withResolvers`, `Array.fromAsync`); use `src/lib/group-by.ts`. A local default may be Node 22 — verify with a Node 20 binary. | Handover gotcha 1 |
| 3 | **Never `prisma db push` to production.** Prod DDL goes through the Neon MCP workflow: `prepare_database_migration` → rehearse on a temp branch → `complete_database_migration(apply_changes=true)`, additive only, each step confirmed. After schema operations, reapply only the idempotent `docs/sql` guard/view scripts — never re-run the non-idempotent expand scripts; `pnpm validate:sql` for any raw SQL. | Handover gotcha 3; SDD §2.4 |
| 4 | Flags default off; enable **one track at a time** after its gates pass, owner only. UI and MCP catalog unchanged when off; reads and enforcement never depend on a flag once data exists. | PRD §3; SDD §6.5 |
| 5 | Owner-scoped everywhere: `userId` from Clerk, never caller-supplied. Foreign IDs → 404, no leakage. | SDD §6.2 |
| 6 | Integer cents in pure cores (`Cents` from `tax-close/types`); Decimal at the core, `toDisplay()` at the edge; `Transaction.date` is a UTC calendar day. | CLAUDE.md; interim roadmap |
| 7 | New routes: `authedRoute` + zod. Attended routes use the existing session + same-origin checks (`src/lib/attended-request.ts`); no bearer. Every new page ships a `page.capabilities.ts` sidecar. | SDD §4; CLAUDE.md |
| 8 | Components ≤ 400 lines; dropdowns in scroll containers use `PortalDropdown`; `router.refresh()` after navigation-following mutations. | CLAUDE.md |
| 9 | MCP: read, propose, or owner-stated only; batches are stored intents approved in the browser (batch resolution via MCP only under `MCP_DIRECT_APPROVAL_ENABLED=1` with in-conversation confirmation, per the 2026-12-06 amendment). Keep `finance-mcp.md` and the `mcp-product-parity.md` inventory exact — a test parses it — and reconnect after tool/flag changes (a first reconnect can time out; retry). | SDD §5; handover |
| 10 | Secrets: never reproduce live credentials in code, docs, tests or output. `secret-box` purposes cannot open each other's ciphertext. **Rotate the Neon credential before the first vendor TIN is stored** (TIN entry can precede the 1099 checkpoint — hold it until the rotation is done). TINs are ciphertext-only, entered and shown (last 4) in the app; MCP sees status only. | SDD §7 |
| 11 | CI-parity local checks with dummy URLs; CI is the source of truth for the full suite (local suites can flake under load — stop leftover Chrome/PG fixtures). New PII (inbound email, vendor tax profiles) extends the owner-erasure/retention review before enablement. | Handover gotcha 2; SDD §7 |

## 2. Checkpoint map

```
 TRACK F · SPLITS            TRACK G · CAPTURE         TRACK H · 1099
 ┌────────┐  ┌────────┐  ┌────────┐   ┌────────┐  ┌────────┐   ┌────────┐
 │   A    │─►│   B    │─►│   C    │   │   D1   │─►│   D2   │   │   E    │
 │ ledger │  │ splits │  │  debt  │   │ bills  │  │ email- │   │  1099  │
 │ lines &│  │ every- │  │ payment│   │ direct │  │   in   │   │ readi- │
 │ splits │  │ where  │  │ splits │   │        │  │        │   │  ness  │
 └────────┘  └────────┘  └────────┘   └────────┘  └────────┘   └────────┘

 Recommended sequence:  A → B → E → D1 → C → D2 → F  (then F closes all tracks)
 Dependencies:          B, E need A · C needs B · D2 needs D1 · F needs all
                        E can ship alone after A if the 1099 window is at risk
 Gates running through: H1 owner inputs · H2 schema steps · H3 data track (parallel)
                        H4 deploy + flag enablement · H5 pilot reviews (per track)
```

| Checkpoint | SDD | Primary gates | Ends with |
|---|---|---|---|
| **A** — Ledger lines & splits core | §2.2, §3.9 | 1, 5 | Split model provable without a database; schema in tree, **not pushed** |
| **B** — Splits everywhere | §3.9, §4–5 | 1, 3, 4, 5 | Parity + snapshot goldens green on disposable Postgres; `LEDGER_SPLITS_ENABLED` off |
| **C** — Debt payment splits | §3.10 | 1, 2, 6 | Propose → browser-approve round-trip on a real debt; flag off |
| **D** — Direct bills & email-in | §3.11–3.12, §2.4 | 2, 6 | Bill + webhook suites green; `INBOUND_RECEIPTS_ENABLED` off |
| **E** — 1099 readiness | §3.13 | 1, 2, 6 + date gate | Report usable on real TY2026 data by 2027-01-15; H5 review before relying |
| **F** — Hardening & enablement | all | all + 8 | Prod DDL applied; flags enabled per track; docs + handover closed out |

## 3. Checkpoints

### Checkpoint A — Ledger lines & splits core

**Goal.** The split model and the shared ledger-line expansion, provable without a database.

**Scope.**

- `src/lib/ledger/ledger-lines.ts` — the `LedgerLine` contract and pure expansion: an unsplit row yields one line; a split row yields one per split and none for the parent; `lineId = transactionId` or `${transactionId}:${splitId}` (SDD §3.9).
- `src/lib/ledger/splits.ts` — pure validation: 2–50 non-zero lines, mixed signs allowed, `Σ lines === parent` exactly; ownership inputs; the refusal predicates behind `409 HAS_SPLITS`; CAS intent on `Transaction.splitRevision`.
- `prisma/schema.prisma` (additive, **not pushed**): `TransactionSplit`; `Transaction.splitRevision`; `AllocationSet.sourceSplitRevision`; `AllocationLine.splitId`.
- `docs/sql/ledger-line-view.sql` — the `"LedgerLine"` view for raw-SQL consumers (disposable databases only for now).
- Colocated tests; property tests for the Σ invariant (random fixtures, mixed signs, cents).
- **Pin the semantics the SDD leaves implicit** — unsplit/delete behavior for parent category/project restoration when the remaining line count is not 1, `sortOrder` rules, mixed-sign display — and record any deviation in the checkpoint report.

**Exit criteria.**

- `pnpm test`, `pnpm lint`, `pnpm test:tz` green on Node 20; no DB push; no behavior change in the running app.
- `loadLedgerLines()` is usable by Checkpoint E without B (if no split rows exist, lines = transactions).
- Report: `docs/checkpoint-a-phase-two-report.md`.

### Checkpoint B — Splits everywhere

**Goal.** One ledger-line truth for every surface; split edits guarded; allocations reference split lines.

**Scope.**

- Service + route: `GET | PUT | DELETE /api/transactions/[id]/splits` with `expectedSplitRevision` (CAS conflict → 409), transactional parent update + line replace in one write; the lock trigger checks the parent's date (SDD §3.9).
- Refusals wired through the whole writer inventory: rules apply + rules agent, payee category cascades, inline edits, `update_transaction`, change sets, property-change intents, movement matching both directions — `409 HAS_SPLITS`.
- Classification (`financial-statements/load.ts`): split expansion as preprocessing; `StatementRowInput.lineId`/`splitId`; maps keyed by line; a legacy transaction-level allocation on a split row warns `ALLOCATION_IGNORES_SPLITS` (rule 1 otherwise unchanged).
- Tax close: bulk allocation derives one allocation line per split line, records `sourceSplitRevision`, and goes stale on a split edit (SDD §3.2).
- **Ledger-line migration** of every aggregator (§3.9 inventory): statements loader; tax-close report/list; accountant export + `get_finance_export`; MCP `summarize_transactions` / `list_transactions` (parent returns `splits[]`); dashboard widgets; pivot and `studio-kpis` (raw SQL → the view); project financials; agent tools. Add the **inventory check** that fails when a module aggregates `Transaction` by category/project without the ledger-line view (gate 3).
- MCP: `get_transaction_splits` (read), `set_transaction_splits` (owner-stated, single row; `expectedSplitRevision` + idempotency key); output schemas, `finance-mcp.md`, `mcp-product-parity.md`.
- UI: split drawer in `/transactions` (+ capability sidecar); owner-facing names with raw IDs as hover attributes only (the 2026-12-06 display convention).
- Disposable Postgres suite: CAS conflict → 409; locked-period split write blocked; foreign IDs → 404; cross-surface parity fixtures; stored snapshot goldens byte-identical (gate 4).
- `LEDGER_SPLITS_ENABLED` gates the editor and write APIs only; the view always expands existing splits; totals unchanged with the flag off.

**Exit criteria.**

- Full local sweep + disposable-PG suites green; parity holds across the gate-3 surface list; snapshot goldens byte-identical; catalog unchanged with the flag off.
- DDL rehearsed on a temp Neon branch only (rehearsal — no prod push).
- Report: `docs/checkpoint-b-phase-two-report.md`.

### Checkpoint C — Debt payment splits

**Goal.** Statement-driven principal/interest splits for debt payments, owner-approved — never an invented balance.

**Scope.**

- Schema: `DebtPaymentRule`; `Debt.interest1098` (owner-entered, per year).
- `src/lib/debts/payment-splits.ts` (pure): window principal `P = B(a₁) − B(a₂)` from dated lender balances; interest `I = S − P`; declining-balance shares at `rateMilliPct` (BigInt, round half-up), scaled so the window's interest equals `I` exactly (largest remainder, residual cent to the last payment); `EXTRA_OR_ODD_PAYMENT` flag; year-end 1098 true-up proposed on December's payment; without two bracketing anchors only owner-entered fixed splits are allowed (SDD §3.10).
- Service + proposals: `preview_debt_payment_splits` (read), `propose_debt_payment_splits` (stores a batch intent); browser approval per SDD §3.10. **Design the batch host in this checkpoint** — the C2 change-set store cannot express split lines (category/project patches only), so either extend it explicitly or add a stored split-batch intent modeled on the allocation-batch pattern (fingerprint/CAS, expiry, idempotency). The owner wants MCP resolution parity (decided 2026-12-07): extend `MCP_DIRECT_APPROVAL_ENABLED` handling to this batch type with identical checks.
- Routes + UI: `GET | PUT | DELETE /api/finance/debts/[debtId]/payment-rule`, `POST …/payment-rule/proposals`; payment-rule panel on debts.
- Refusals: leases can't be targeted; payees with `LEASE_IN_LOAN_PRINCIPAL` hits are refused.
- Tests: integer math at 6.125% and other rates; anchor windows; odd/extra payments; true-up; owner isolation.

**Owner inputs.** Dated debt statements/balances and 1098 interest entries (H1/H3). Leases are excluded — they are not debt.

**Exit criteria.** Suite green; one attended propose → approve → read-back round-trip on a real debt once H3 supplies statements; write path held until `LEDGER_SPLITS_ENABLED` is enabled. Report: `docs/checkpoint-c-phase-two-report.md`.

### Checkpoint D — Direct bills & email-in

**Goal.** Bills without a work order, and a forwarding address that turns email into receipts (and draft bills) — nothing from an email touches the ledger.

**D1 — Direct bills.**

- Schema (§2.4 step 1): `Bill.userId` nullable → backfill from work order → required; `workOrderId` relaxed; `workspaceId` required when `workOrderId` is null; `BillSource` enum (`source` defaults `WORK_ORDER`). Existing work-order flows unchanged.
- Ownership: `billOwnerWhere(userId)` covering work-order and standalone bills (SDD §3.11).
- Routes + UI: `POST /api/bills`, `PATCH | DELETE /api/bills/[billId]`; direct bill modal in `/vendors`.
- MCP: `list_bills` output gains `workOrderId: string | null`, `projectId: string | null`, `source`; `create_direct_bill` (draft). Schemas + docs + inventory.
- Accounting: bills are evidence/payables only — never in the P&L, tax close or cash flow; linking a bill to a payment row makes that row non-editable through MCP/change sets by design.
- Tests: extended obligations suite (ownership, null work order, foreign IDs).

**D2 — Email-in.**

- `InboundReceiptAlias` (`tokenHash`; sealed `tokenCipher` via the generalized `secret-box` purpose `inbound-alias`; rotation with a 14-day previous-token grace; 50 emails/day); `InboundEmail` (dedupe on `providerEmailId`, `SenderTrust`, statuses); `Receipt.source / inboundEmailId / originalFileKey`.
- Webhook `POST /api/webhooks/inbound-receipt`: Svix signature verification (invalid → 401), metadata-only payload, token routing (`received_for` first, then to/cc), return 200 then `enqueueJob('inbound-receipt')`.
- Job: fetch body/attachments (≤ 5 × ≤ 10 MB, PDF/JPEG/PNG/WebP only), **private** original storage + thumbnail (never a public URL), extraction (image vision; PDF `file-parser`; sanitized HTML/text bodies), Receipt rows deduped by `originalHash`; an invoice-shaped document becomes a draft Bill only when the vendor already exists. Nothing from an email creates vendors, payment details or ledger rows.
- Matching: reuse the `suggest-transactions` scoring (extracted to `receipt-matching.ts`); HIGH-confidence auto-link only for `OWNER_VERIFIED` senders; unverified senders get suggestions only; Gmail forwarding confirmations are shown, never auto-confirmed.
- UI + routes: email-in settings + inbox in `/receipts`; `GET /api/receipts/inbound-alias`, `POST …/rotate` (attended), `GET /api/receipts/inbound`; `list_receipts` gains `source`.
- Owner setup (H1): Resend receiving enabled + MX for the inbound domain; verified owner sender addresses; private-storage decision — owner preference (2026-12-07): match the existing file-storage service, private mode with time-limited links (confirm exact setup at design).
- Latency: in-process drain usually ≤ 2 min; the 10-minute cron drain is the fallback. `INBOUND_RECEIPTS_ENABLED` gates the feature; the camera/upload path is untouched.

**Exit criteria.** D1 and D2 each reviewable on their own; bill + webhook tests green (bad signature → 401, retries deduped, limits, trust labels, no auto-links for unverified senders); no public URLs; D2 catalog unchanged with `INBOUND_RECEIPTS_ENABLED` off, and D1 (unflagged per PRD §5) reviewed before it rides the enablement deploy. Report: `docs/checkpoint-d-phase-two-report.md`.

### Checkpoint E — 1099 readiness

**Goal.** TY2026 1099-NEC candidates, W-9/TIN readiness and an owner-reviewed report — usable by 2027-01-15.

**Scope.**

- `src/lib/tax-1099/`:
  - **Scope:** ledger lines in the tax year from the accounts in that year's tax close (or owner-marked business accounts), excluding `PERSONAL` workspaces (SDD §3.13.1).
  - `thresholds.ts` — 2025 → 60,000¢; 2026 → 200,000¢; 2027 → 210,000¢ ($2,100, IRS Rev. Proc. 2026-35 §.52, added 2026-12-11 after verifying the IRS-published figure); 2028+ only when published (until then the report refuses with "threshold not published"); comparison is `≥`.
  - `compute.ts` — positive candidates only: service groups (Repairs, Cleaning & maintenance, Landscaping & grounds, Management fees, Commissions, Legal & other professional fees), owner-tagged categories, and `CAPITAL_PURCHASE` lines to 1099-trackable vendors. Never candidates: supplies/goods, rent, utilities, taxes, insurance, interest, HOA; never `TRANSFER`, `CARD_PAYMENT`, `LOAN_PRINCIPAL`, `OWNER_DRAW`, `DEPOSIT_RETURNED`. Card/debit/network payments are excluded into `excludedNetworkCents` (versioned pattern table, owner-overridable per payee); Zelle, ACH, checks and cash stay reportable. Vendor resolution: `Bill.vendorId`, else `Payee.vendorId`; unlinked payees at/above threshold → `UNLINKED_PAYEE_REVIEW`. Exemptions: C/S corps, tax-exempt, government — except attorneys, always listed. Statuses: `READY`, `MISSING_W9`, `MISSING_TIN`, `MISSING_ADDRESS`, `UNKNOWN_CLASSIFICATION`, `BELOW_THRESHOLD`, `EXEMPT`.
  - `export-csv.ts` — app-only download.
- Vendor readiness: `Vendor.taxClassification / isAttorney / is1099Trackable / mailingAddress`; `taxIdCipher` (seal purpose `vendor-tin`). **Rotate the Neon credential before any TIN is stored.** TIN entry and last-4 display are app-only; MCP sees `tinStatus` only.
- Routes + UI: `PATCH /api/vendors/[vendorId]` (tax profile; TIN app-only), `PATCH /api/payees/[id]` (`vendorId`), `/tax-1099` report, `GET /api/finance/tax-1099?year=`, `GET /api/finance/tax-1099/export?year=` (attended).
- MCP: `preview_1099_readiness` (totals, statuses, `tinStatus: PRESENT | MISSING` only — no digits, addresses, document names or URLs); `link_payee_to_vendor`; `update_vendor_tax_profile` (no TIN). Schemas + docs + inventory.
- Copy: "Potentially reportable — reporting applies only to payments made in the course of a trade or business; the preparer determines." Results are readiness only; the agent never files, sends, or shares the CSV.
- Tests: card/debit/network exclusions; goods never candidates; attorney and corporation rules; boundaries at 599.99/600.00 (2025), 1,999.99/2,000.00 (2026) and 2,099.99/2,100.00 (2027); owner isolation.

**Dependencies.** Checkpoint A (ledger lines); the H3 data track — 2026 import through December, payee→vendor links, vendor classifications, W-9/TIN collection.

**Date gate.** Report usable on the real TY2026 books by **2027-01-15**; forms due **2027-02-01**. If the window is at risk, reorder: ship E immediately after A (PRD §5: "ships alone if Phase 2 slips").

**Exit criteria.** Suite green; report run on the real 2026 books; no card/app payment or goods purchase appears as a candidate (PRD metric 7); `TAX_1099_ENABLED` is enabled for the owner once the gates pass, and the owner/preparer review (H5) must pass before the report is relied on for filing. Report: `docs/checkpoint-e-phase-two-report.md`.

### Checkpoint F — Hardening & enablement

**Goal.** Ship it — to the owner only.

**Scope.**

1. Reviewer + adversarial pass; fix findings; full gate sweep (lint, test, test:tz, capabilities check, `pnpm validate:sql`, build, every disposable-PG suite, the parity inventory check, snapshot goldens).
2. Rehearse and apply the outstanding prod DDL via the Neon MCP workflow (prepare → temp branch → complete, apply_changes=true), including the multi-step migrations (`Bill.userId`, `Vendor.taxIdCipher`) one confirmed step at a time (H2); reapply the idempotent `docs/sql` guard/view scripts after schema operations.
3. Deploy approval (H4): push `main` → CI + Fly; verify `gh run list`, health, and the MCP catalog after reconnect (a first reconnect can time out — retry).
4. Enable flags **one track at a time** once that track's gates are green and its checkpoint report is complete (H4 approval); the H5 review follows enablement and must pass before the track is relied on: `TAX_1099_ENABLED` first if the window demands, then `LEDGER_SPLITS_ENABLED`, then `INBOUND_RECEIPTS_ENABLED`. Confirm totals don't change when a flag is off, and that reads/enforcement do not depend on flags.
5. Docs closed out: `finance-mcp.md`, `mcp-product-parity.md` (inventory exact), the progress tracker below, the handover; privacy coverage for new PII (inbound email, vendor tax profiles) folded into the owner-erasure/retention plan.
6. First-week watch: cross-surface parity spot-checks, webhook failure inbox, no unverified-sender auto-links, sane 1099 statuses.

**Exit criteria.** Deploys green; owner-only flags on per track; H5 reviews recorded; handover updated.

## 4. Gate → checkpoint matrix (SDD §6)

| # | Gate (SDD §6) | Applies at |
|---|---|---|
| 1 | Pure-core invariants: split Σ and expansion; debt-split integer math at 6.125%; 1099 exclusions and boundaries | A, B, C, E |
| 2 | Real-database tests: split CAS → 409; lock coverage of every new writer; owner isolation for every new model/route | B, C, D, E |
| 3 | Cross-surface parity: totals identical across statements, tax close, accountant export, `summarize_transactions`, `get_finance_export`, pivot, dashboard, Studio KPIs — with the inventory lint | B (D/E conform) |
| 4 | Snapshot compatibility: existing stored statements payloads (legacy `2026.1` and current `2026.2`) and every stored tax-close snapshot render byte-identically; new payloads stay byte-identical across re-downloads after ledger edits | B |
| 5 | Flags off → totals unchanged (splits still expand, locks still enforce) | A–E |
| 6 | Security & MCP governance: webhook signature → 401, retries deduped, attachment limits, no public URLs; `preview_1099_readiness` has no TIN digits/addresses/URLs; `secret-box` purposes isolated; propose tools write only intents; catalogs unchanged with flags off | C, D, E |
| 7 | GMAS 2025 replay — Phase 1, historical; unchanged by this plan | — |
| 8 | Standard checks: lint, test, test:tz, capabilities, build, `validate:sql`, Postgres suites, parity inventory | F (all runs) |

## 5. Human gates

| Gate | What | When | Owner action |
|---|---|---|---|
| **H1** | Phase 2 inputs & decisions: (a) start/complete the 2026 import; (b) vendor list, tax classifications and W-9/TIN collection plan for candidates; (c) dated debt statements + 1098 entries (vehicle loan only — leases excluded); (d) Resend receiving + DNS/MX for the inbound domain and the verified sender addresses; (e) private-storage choice for inbound originals; (f) confirm no escrowed mortgages (R6.3 stays deferred); (g) whether debt-split batches should also resolve via MCP | Before the referencing checkpoint: (a)(b) E; (c)(g) C; (d)(e) D2; (f) C (non-blocking) | Provide / decide |
| **H2** | Schema step confirmations: each additive push and each multi-step migration step (`Bill.userId`, `Vendor.taxIdCipher`), rehearsed on a temp branch first — never `db:push` to prod | Before the referencing flag is enabled | Explicit confirmation per step |
| **H3** | Data track (§6) — runs in parallel | Throughout | Owner supplies imports/statements/W-9s |
| **H4** | Deploy approval: push `main` → CI + Fly; enable flags one track at a time once that track's gates are green. Neon credential rotation completed before the first TIN entry (H3 — can precede the 1099 checkpoint) | When a track's checkpoints are complete | Explicit approval |
| **H5** | Per-track pilot reviews / sign-off: splits parity spot-check on real data; debt-proposal round-trip; email-in safety review (unverified senders, dedupe, limits); 1099 report reviewed with the preparer ("potentially reportable" only; the owner files externally — the app never files) | After the track is enabled for the owner (H4) and before relying on it; findings can pause the track | Review / sign off |

## 6. Data track (owner + agent; starts on arrival)

**Sequencing note (2026-12-09):** this track is **deferred until Dad's material arrives (about a week)** — see "Current focus" at the top. Until then the work is container readiness (fixtures, preview/quarantine paths, browser verification, arrival runbook), **not** production data entry. This section is retained unchanged as the intake checklist to execute on arrival.

| Item | Detail | Needed by |
|---|---|---|
| 2026 ledger import | Jan–Nov now; December after month-end. Everything downstream (1099 candidates, debt splits, receipt matching) reads it | E review; C/D value |
| Payee → vendor links | The 85 service payments (57 by Zelle from business checking) resolved to vendors; card/app payers excluded from 1099 candidates but still classified | E |
| Vendor classifications + W-9/TINs | Entity type per vendor (C/S corp, exempt, attorney), mailing address, W-9 collection for candidates; TINs entered app-only | E |
| Debt evidence | Dated balances/statements for the vehicle loan + 1098 interest entries; leases are not debt (R6.2) | C |
| Capture setup | Resend receiving enabled, MX for the inbound domain, verified sender addresses, webhook secret, private-storage decision | D2 |
| Escrow check | Confirm no escrowed mortgages — keeps R6.3 deferred | C (non-blocking) |

### The 1099 window

| When | What |
|---|---|
| Now – 2026-12-31 | Start H1/H3: 2026 import, vendor list, W-9 collection. Build A → B; start E if the schedule allows |
| By 2027-01-15 | E report usable on the real books; owner + preparer review the candidate list and statuses |
| 2027-02-01 | Recipient + IRS 1099-NEC deadline (Jan 31, 2027 is a Sunday) — the owner/preparer files **outside** the app; the app provides the reviewed CSV/workpaper |
| Fallback | If B slips, pause after A and ship E alone with a partial F — H2 (push A + E schema) → deploy → enable `TAX_1099_ENABLED` for the owner → H5 review — then resume B |

## 7. Verification cheat sheet

```bash
# Engine + unit (gates 1, 5)
pnpm test
pnpm lint
pnpm test:tz
pnpm run build:capabilities --check
DIRECT_URL="postgresql://x:x@localhost/x" pnpm build

# Disposable Postgres suites (explicit loopback URL, port, name ends _test)
#   existing suites are extended (obligations for D1, financial statements for B goldens);
#   B adds a splits suite following the same vitest.*-postgres.config.ts pattern
pnpm test:ledger-postgres
pnpm test:obligations-postgres
pnpm test:financial-statements-postgres

# Raw SQL (LedgerLine view, studio-kpis/pivot) — real DIRECT_URL locally, throwaway PG in CI
pnpm validate:sql

# Deploy check (only after approval)
gh run list --repo takingbackfunday/backoffice-ai --limit 3
curl -sS https://backoffice.cv/api/health
```

CI slots new disposable-Postgres steps beside the existing `test:ledger-postgres` / `test:obligations-postgres` / `test:financial-statements-postgres` steps in the single `lint-test-build` job.

## 8. Risk register

| Risk | Mitigation |
|---|---|
| Cross-surface drift during the ledger-line migration (28 modules) | One shared loader + the parity inventory lint + gate-3 fixtures; migrate all aggregators in B in one reviewable diff |
| Split edits racing or going stale | `expectedSplitRevision` CAS → 409; transactional replace; parent semantics make a bypassing consumer visibly uncategorized/unassigned |
| Legacy snapshots changing | Gate 4 golden files: legacy `2026.1` and current `2026.2` statements payloads plus stored tax-close snapshots render byte-identically; snapshots are never recomputed |
| `Bill.userId` / `Vendor.taxIdCipher` multi-step migrations half-applied | One confirmed step at a time; temp-branch rehearsal; verify no nulls before `NOT NULL`; fail closed |
| Email-in fraud or overreach | Sender-trust labels; no auto-links for unverified senders; nothing creates vendors, payment details or ledger rows; attachment limits; 50/day; signature verification |
| Public file URLs | Private storage + short-lived signed links for originals; never a `ufsUrl` |
| TIN exposure | Cipher-only storage, app-only entry, status-only MCP; **credential rotation before storage**; `secret-box` purpose isolation |
| Missing the 1099 window | Date-bound checkpoint; ships alone after A; explicit card/app exclusions; "potentially reportable" label; preparer review |
| Resend receiving availability/latency | Confirm plan and DNS early (H1); 10-minute cron fallback; the existing camera/upload path keeps working |
| MCP catalog/doc drift | The parity test parses the inventory table — keep it exact; reconnect after flag changes and retry the first failed attempt |
| Local suites flake under load | CI is the source of truth; stop leftover Chrome/PG fixtures (handover gotcha) |
| Owner availability for H1/H3 | Sequence E to protect the January review window; keep each checkpoint's owner asks small and explicit |
| New PII (InboundEmail, vendor tax data) outside retention/erasure | Extend the owner-erasure/retention review before the relevant flag is enabled |

## 9. Progress tracker

| Checkpoint | Status | Evidence | Date |
|---|---|---|---|
| A — Ledger lines & splits core | ✅ complete — schema in tree only (not pushed) | [report](../archive/checkpoint-a-phase-two-report.md); commits `725f61c`, `33f4d32` | 2026-12-07 |
| B — Splits everywhere | ✅ shipped — all gates green; H2 prod DDL applied 2026-12-07/08 (see H2 row); `LEDGER_SPLITS_ENABLED=1` in prod (v330/v331, 2026-12-07); MCP splits round-trip re-verified on real data 2026-12-10 (totals unchanged); 2026-12-11 finish-line: splits PG suite re-run green locally (10/10, incl. single-line UNSLIT promotion + CAS) and drawer Save/Remove paths code-audited — signed-in browser eyeball still owner-pending | [report](../archive/checkpoint-b-phase-two-report.md); commits `2e339a0`, `45a748d`, `572e776`, `1ec669c`, `a8617b2`, `397d328` | 2026-12-11 |
| C — Debt payment splits | ◐ in progress — pure core + rule service + `DebtSplitBatch` store (allocation-batch pattern, design in report) + routes + review page + MCP tools landed locally 2026-12-08 (PG suite 6 green); H2 prod DDL applied 2026-12-08 (migration `83d8b9c9…`, guards reapplied, totals unchanged), stack pushed/deployed same day; fixed-split entry + payment-rule panel UI landed in the Gap-2 closeout (per C report); panel browser pass + H1c real-debt round-trip deferred by owner 2026-12-09 (0 Debt rows in prod); 2026-12-11: Add-bill-with-vendor render proof added (`work-order-row.browser.test.tsx`) — signed-in eyeball + H1c still pending | [report](../archive/checkpoint-c-phase-two-report.md) | 2026-12-11 |
| D — Direct bills & email-in | ◐ built + deployed 2026-12-09 (owner pulled D into container scope; owner-approved push `10e6a3f`, CI+Deploy green) — D1 direct bills (schema/service/routes/MCP/UI) + D2 email-in (alias/webhook/job/inbox UI, flag off) proven on disposable-PG fixtures; H2 prod DDL applied 2026-12-09 (migration `f919c1e9…`, guards reapplied, totals unchanged — deploy-before-DDL `P2022` window fixed same day, see report); Resend/MX setup (H1) deferred by owner (fixtures only); browser passes pending (MCP splits/1099-preview pass done 2026-12-10 — see [MCP pass record](../archive/mcp-pass-record-2026-12-10.md); D1 bill via MCP blocked by 0 owned vendors); 2026-12-11: splits + tax-1099 PG suites re-run green locally and Add-bill render proof added — signed-in eyeball still owner-pending, Resend/MX still deferred | [report](../archive/checkpoint-d-phase-two-report.md) | 2026-12-11 |
| E — 1099 readiness | ◐ shipped — stack deployed 2026-12-08 (v333), `TAX_1099_ENABLED=1` in prod (Fly-verified 2026-12-09); pure core + service + routes + `/tax-1099` UI + MCP tools + sealed TINs; prod schema applied via H2 (see report); MCP parity shipped 2026-12-10 (category tag, payee disposition/vendor fields, `list_vendors`/`get_vendor` — verified live after reconnect); real-data H5 pending H1a/H1b | [report](../archive/checkpoint-e-phase-two-report.md); [MCP pass record](../archive/mcp-pass-record-2026-12-10.md) | 2026-12-10 |
| F — Hardening & enablement | ◐ in progress — fixture gate sweep mostly done 2026-12-09; doc-lag cleanup + MCP 1099 parity shipped 2026-12-10 (see [MCP pass record](../archive/mcp-pass-record-2026-12-10.md)); per-track prod DDL/flags already applied via H2/H4; 2026-12-11 finish-line pushed/deployed same day on owner instruction (push-only, prod flags unchanged; CI `48791438222` + Deploy `48791438005` success, health ok): P0 code/PG proofs + hub render tests, final-approval validated on disposable PG (`pnpm test:final-approval-postgres`, no mirror instances, flag not enabled anywhere), coverage waivers design-only + deposit-substantiation docs corrected (see [final approval pilot](../tax-close-final-approval.md)), 2027 1099 threshold $2,100 added (Rev. Proc. 2026-35 §.52); remaining: owner signed-in eyeball, H5 reviews on real data at arrival | [handover](../archive/handover-2026-12-11-tax-flow-finish-line.md) | 2026-12-11 |

| Human gate | Status | Date |
|---|---|---|
| H1 — Owner inputs & decisions | ◐ partial — 2026-12-07: H1d/e/g recorded; H1a–c await Dad's material (~1 week from 2026-12-09, see [arrival runbook](../arrival-runbook.md)); H1f escrow check still open; D2 Resend/MX setup deferred by owner 2026-12-09 (fixtures only, flag off); Neon rotation still required before first TIN | 2026-12-10 |
| H2 — Schema step confirmations | ◐ partial — Phase 2 expand + guards/view applied 2026-12-07 (session #8); E+C additive schema applied 2026-12-08 via Neon MCP (prepare→rehearse→complete, guards reapplied); `DebtSplitBatch` table applied 2026-12-08 (migration `83d8b9c9…`, guards reapplied, totals unchanged); D steps (`Bill.userId` multi-step + additive D2 tables) applied 2026-12-09 (migration `f919c1e9…`, guards reapplied, totals unchanged) | 2026-12-09 |
| H3 — Data track complete | ☐ pending — **deferred by owner choice (2026-12-09) until Dad's material arrives (~1 week)**; current tranche is container readiness, not data entry (see "Current focus" + §6 note) | |
| H4 — Deploy approved + flags enabled per track | ◐ partial — v330/v331 deployed 2026-12-07; `LEDGER_SPLITS_ENABLED=1` (global, owner-accepted; no allow-list); v332 (F1 fix) + v333 (E stack) deployed 2026-12-08; D stack + H2 DDL 2026-12-09, invoices `8c0e34b` + MCP 1099 parity `17b6ac1` deployed 2026-12-10 (CI `48570874483` + Deploy `48570874414` success); prod flags verified 2026-12-09/10: `TAX_1099_ENABLED=1`, `LEDGER_SPLITS_ENABLED=1`, `MCP_TAX_CLOSE_ENABLED=1`, `MCP_DIRECT_APPROVAL_ENABLED=1`, `INBOUND_RECEIPTS_ENABLED` off | 2026-12-10 |
| H5 — Per-track pilot reviews / sign-off | ◐ MCP path pass — splits create/edit/CAS-reject/unsplit verified on real data 2026-12-08 (totals unchanged); browser drawer Save/Remove + owner UI eyeball not exercised (owner accepted MCP tie-out); UI-unsplit finding F1 fixed and deployed in v332 (2026-12-08; browser verification still pending); splits MCP round-trip re-verified 2026-12-10 (create rev 4 → unsplit rev 5, totals + 1099 preview unchanged) — see [H5 record](../archive/h5-splits-review-2026-12-08.md) and [MCP pass record](../archive/mcp-pass-record-2026-12-10.md); 2026-12-11: final-approval pilot validated on a disposable reconciled rental fixture (local PG only, flag not enabled in prod); per-track H5 on real data + owner signed-in browser eyeball pending arrival | 2026-12-11 |
