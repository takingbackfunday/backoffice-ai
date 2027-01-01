# Bank-to-Books — scope and remaining work

Reviewed 30 December 2026 against `a73b3b7` (H2b deployed; CI `52754585419`
success, Deploy `52754585362` success), on top of `b97beb2` and `2de4929`
(RD-2 shipped; CI `52732069919` success, Deploy `52732069961` success). H2b
Phases 1–4 are deployed in production: migration
`20261230000100_finance_export_snapshot` was applied to Neon production on
2026-12-30 (owner-approved). **Grouped by requirement; the approved sequence below controls order, not row order.**
No row grants permission. Use [STATUS](STATUS.md) for current authority, dated rollout and open operational checks;
the [PRD](../proposals/prd-bank-to-books.md) owns outcomes. “Implemented” refers to repository code within the stated scope.

## Approved direction and sequence (29 December 2026)

Samuel approved Decision 1 on 29 December 2026. It authorizes living-document updates
only; implementation still needs separate approval. No row grants permission.

1. **P0 — operational verification (not a code increment).** Separately authorize and
   evidence the first genuine CSV import, first attended-worker job, full privilege
   matrix, rollback/restore drill and erasure custody/backup replay. The
   [V3 local PG17 rehearsal](P0-OPERATIONAL-VERIFICATION.md#local-postgresql-17-rehearsal)
   passed and the cluster was disposed of (OPS-3). Live privilege and runtime
   verification remain open. See [execution policy](DECISIONS.md#execution-policy).
2. **R2-v1 — read-only Tax Close transfer review.** Enrich
   proposals with both legs' account, date, description and amount and show them
   without a write path. Deployed to web in `fd67401` on 29 December 2026; see [rollout](STATUS.md#recorded-rollout).
3. **R2-v2 — confirm (`05fb0f8`).** Tax Close only. Owners must first be able to
   undo eligible matches. Block matched-leg amount/date/account changes until then;
   keep readers fail-closed. Owner saved-match unmatch, accurate guard guidance and
   the revision safeguard shipped as `d009748`. The confirmation route and UI
   deployed separately as `05fb0f8`.
4. **R3 (deployed in `283ea4e` containing `30b5715`).** Preview and approve a future Payee rule for several Description
   variants. Keep the imported Description editable and intact (RD-4).
5. **H1 (deployed in `283ea4e` containing `30b5715`) then H2b.** Forward classified expense evidence supports live
   and saved-revision drill-down. H2b decisions settled 30 December 2026
   (H2b-1 to H2b-4 in [DECISIONS](DECISIONS.md)): RD-2 statement-immutability
   gate shipped in `2de4929`; H2b Phases 1–4 deployed in `b97beb2` (grant
   classification/migration record in `a73b3b7`; migration
   `20261230000100_finance_export_snapshot` applied to Neon production on
   2026-12-30; preview→save UI affordance and v2 tie-out remain follow-ups).
   Workbook-to-statement tie-out deferred to v2.
6. **Deferred:** native connections B1–B2; feed-specific I1–I2 including package 2C;
   S1/S2; the dedicated account-month screen; broad statement expansion.

**Release assessment:** [RC-2](STATUS.md#local-release-assessment) groups PLAN-2,
PLAN-4 and PLAN-5 after local fixes for missing proposal legs, conflicting split
currency headers, date scoping and post-commit comparisons; it is deployed as `fd67401`.
PLAN-6 owner recovery and the revision safeguard were pushed as `d009748`.
See [recorded rollout](STATUS.md#recorded-rollout) for web deployment and CI.
Capture-triggered mixed-submission guidance, stale suggestion protection and
completion copy are deployed with R3 and H1 in `283ea4e` containing `30b5715`;
the two `<Link>` lint errors were fixed in `361e062`, after which CI and
Deploy succeeded for `361e062` and for `2de4929` (RD-2). H2b followed in
`b97beb2`/`a73b3b7` (CI `52754585419` / Deploy `52754585362` success on
`a73b3b7`; production migration applied 2026-12-30).

## Correctness and account-month evidence

| ID | State | Remaining boundary or dependency | Contract |
|---|---|---|---|
| C1 | Implemented: trustworthy receipt matching | Keep ambiguous debits unlinked; preserve the locked uniqueness recheck. | [Increment 1 §2](../proposals/sdd-bank-to-books.md) |
| C2 | Implemented: safe deletion | Preserve selection confirmation, all-or-nothing ownership/blocker checks and refresh. Ledger deletion never authorizes evidence purge. | [Increment 1 §3](../proposals/sdd-bank-to-books.md) |
| C3 | Implemented: partial transfer accounting | Preserve unmatched remainders, gross unresolved blockers and historical snapshots in downstream reporting. | [Increment 1 §4](../proposals/sdd-bank-to-books.md) |
| M1 | Implemented in place: account, month, currency, activity and totals | Count each bank entry once. R1a governs filtered portions. | [Increment 1 §5](../proposals/sdd-bank-to-books.md) |
| M2 | Implemented: evidence basis | Keep observed activity, declared coverage, owner attestation and bank reconciliation distinct. | [Increment 1 §5](../proposals/sdd-bank-to-books.md) |
| M3 | Implemented for eligible evidence | Existing close: read-only period preview. No close: F1–F4 compare eligible captured CSVs. No missing-line claim from ledger activity alone. | [Increment 1 §5](../proposals/sdd-bank-to-books.md), [Increment 2 §6](../proposals/sdd-bank-to-books-increment-2.md) |
| M4 | Implemented: scoped actions and return | Preserve account, month and origin through upload, review, cancellation and refresh. | [Increment 1 §5](../proposals/sdd-bank-to-books.md) |
| M5 | Implemented: exact receipt navigation | Show only the charge's linked receipts; an absent link does not prove missing required evidence. | [Increment 1 §5](../proposals/sdd-bank-to-books.md) |
| Dedicated screen | Deferred | Demonstrate material need beyond current links. Walkthrough waived; no measured benefit assumed. | [PRD §§2, 9](../proposals/prd-bank-to-books.md) |

## CSV checking and import safety

| ID | State | Remaining boundary or dependency | Contract |
|---|---|---|---|
| F1 | Implemented: separate protected source facts, account deletion blocker and operator procedure | Verify recovery access, backup expiry and erasure replay before use. No self-service erasure. | [Increment 2 §§4, 7](../proposals/sdd-bank-to-books-increment-2.md), [purge](../source-statement-evidence-purge.md) |
| F2 | Implemented: signed server-parsed CSV capture | Capture and ledger commit are atomic. The local [mapper check](../../src/components/upload/capture-separation.ts) asks owners to separate incompatible signed previews or refresh. Unsigned mixed imports remain available without capture. RC-2 checks both mapped split headers for currency conflicts before confirming `$`/`£` against one explicit compatible code. Live path still unproven. | [Increment 2 §5](../proposals/sdd-bank-to-books-increment-2.md) |
| F3 | Implemented: read-only comparison after commit | Keep incomplete evidence unavailable and differences visible even at net zero. RC-2 preserves post-commit comparisons independently of scoped-read limits. Local UI explains unsupported formats and distinguishes zero additions from a completed import. | [Increment 2 §6](../proposals/sdd-bank-to-books-increment-2.md) |
| F4 | Implemented: return visits and opt-in replacement | RC-2 counts only intersecting batches against the 200-batch limit. The 20,000-line, 10,000-ledger-row and 10,000-repair-candidate limits fail explicitly rather than returning partial results. The 15-second timeout remains. Replacement supersedes evidence, not ledger history. | [Increment 2 §§7–9](../proposals/sdd-bank-to-books-increment-2.md) |
| I1 | Partial: existing [file deduplication](../../src/lib/dedup.ts); feed preview unbuilt | Explain each input outcome, retain genuine duplicates and refunds, resolve uncertain identity per owner, provider and account. Exact file hashes alone are insufficient. File-only overlap around attended-worker artifacts and capture-triggered mixed submissions is a live manual-path gap; feed preview remains deferred with native connections. | [PRD §5](../proposals/prd-bank-to-books.md), [Port §§3.5–3.6](../proposals/sdd-bank-connections-actual-port.md) |
| I2 | Partial: edited file rows supported; cross-source replay unbuilt | Preserve edits, splits and links. Prove locked all-or-nothing commit, concurrent and lost-response retries, reconnect and both overlap directions. Feed-specific file-after-feed package 2C remains deferred with feeds and needs explicit approval before live feed imports; handled separately from the live file-only gap. | [Port §§3.6–3.8, 5](../proposals/sdd-bank-connections-actual-port.md) |

## Repeated work and accountant evidence

| ID | State | Remaining boundary or dependency | Contract |
|---|---|---|---|
| R1a/b | Implemented: same-line filters, currency totals, named fixed/rolling views | Saved scope covers URL-backed conditions, not arbitrary local search or MCP parity. Missing scope blocks applying. | [Transaction views §§3, 7](../proposals/sdd-bank-to-books-r1a.md) |
| R2a | Implemented: proposer, close-scoped write safeguards and reader parity | Preserve ambiguity, exact replay, locks and distinct close decisions. See residual risks before widening scope. | [Movement guards §§4–7](../proposals/sdd-bank-to-books-r2a.md) |
| R2 | Read-only review in `fd67401`, owner unmatch in `d009748`, confirmation in `05fb0f8` | Confirm one reviewed exact opposite, unsplit, same-currency pair in an editable Tax Close. Recheck the reviewed revision, both entries, uniqueness in both directions and allocation conflicts. Without valid scope show a candidate only. R2-3 through R2-5, C3 and R2a constrain accounting. See [verification](STATUS.md#verification-basis). | [PRD §6](../proposals/prd-bank-to-books.md) |
| R3 | Deployed in `283ea4e` containing `30b5715` (CI/Deploy green after lint fix `361e062`) — [Payee rule](../../src/app/api/rules/payee/route.ts) and [import comparison](../../src/lib/mcp/saved-rule-simulation.ts) | Transactions → Make rule previews matches, wins, changed fields and competing priorities. Sample scope does not limit future imports. No historical edits on save. Review availability and flag rollout remain separate. | [PRD §6](../proposals/prd-bank-to-books.md), [saved rules](../specs/sdd-mcp-saved-rules.md) |
| R4 | Backlog: Rules Health | Inspect overlaps, possible redundancies, rules with no wins, missing automation and broad matches within a stated sample. Preview changes individually. | [PRD](../proposals/prd-bank-to-books.md#rules-backlog), [SDD §8](../proposals/sdd-bank-to-books.md#8-rules-backlog) |
| R5 | Backlog: Payee rules in Monthly Review | Bring the multi-variant editor into the existing opt-in offer. Preserve receipt scope, exclusions, assignment requirements and one-time corrections. | [PRD](../proposals/prd-bank-to-books.md#rules-backlog), [SDD §8](../proposals/sdd-bank-to-books.md#8-rules-backlog) |
| H1 | Deployed in `283ea4e` containing `30b5715` (CI/Deploy green after lint fix `361e062`) — [expense drill-down](../../src/components/financial-statements/project-expenses.ts) | Operating expenses only. Follow exact classified portions in the same revision, scope and currency. Withhold shared parent details on partial selections. Never fill old snapshot gaps from live data. | [PRD §7](../proposals/prd-bank-to-books.md), [statements](../specs/sdd-interim-financial-statements.md) |
| H2a-1/2 | Implemented: split withholding and optional business-only export | Preserve scope, role and parent evidence restrictions in every preview and output. `receiptCount` counts parent evidence once; bill/payment flags repeat on fully included split lines and are withheld on partial scope. Live exports are not reproducible saved versions; in H2b (`builderVersion = 'h2b-1'`, deployed in `b97beb2`) money cells in Summary/Transactions and the pivots are numeric (`t: 'n'`) and the 50,000-row cap is checked early, before row-building, though pivot growth is uncapped. | [Accountant export §§3–5](../proposals/sdd-bank-to-books-h2a.md) |
| H2b | RD-2 gate shipped in `2de4929`; H2b Phases 1–4 deployed in `b97beb2` (grant classification/migration record in `a73b3b7`; migration `20261230000100_finance_export_snapshot` applied to Neon production on 2026-12-30; CI `52754585419` / Deploy `52754585362` success on `a73b3b7`; preview→save UI affordance and v2 tie-out remain follow-ups); decisions H2b-1 to H2b-4 in [DECISIONS](DECISIONS.md) | **RD-2 gate first (H2b-1):** block `deleteSet(..., { force: true })` whenever a set has issued snapshots (erasure-only path); no silent `ISSUED -> DRAFT` demotion in `updateSet` or `saveVarianceNotes` — require explicit return-to-draft or block edits while issued. **Storage (H2b-2):** store sanitized JSON (`payload`) and exact XLSX bytes (`workbook` Bytes + `workbookHash`); derive the v1 evidence index from existing export rows (no extra receipt fetches); strip owner-only `unresolvedByCurrency` and withheld partial-split parent fields before persistence. **Tie-out deferred (H2b-3):** workbook-to-statement tie-out is v2; ship saved, versioned workbooks first with a clear warning that workbook totals are not classified statement figures. **Save/revisit/download (H2b-4):** extend the existing accountant export entry point with a Saved versions list; preview-hash-bound save (stale preview -> `409`); sequence `v1, v2, ...` per canonical scope fingerprint; auto-label plus optional owner free-text label stored outside the hash; download-only list in v1 (no diff view); immutable in v1 (no delete button; erasure-only); app-download only (no new MCP read tool in v1). Corrections create new versions. Depends on H2a protections, not feeds. Phase 4 ships the download-only Saved versions list; preview→save remains API-only in this slice. | [PRD §7](../proposals/prd-bank-to-books.md), [DECISIONS](DECISIONS.md#product-and-accounting) |

## Native connections and conditional settlements

| ID | State | Remaining boundary or dependency | Contract |
|---|---|---|---|
| B1 | Phase 0 design complete; no provider code; implementation paused | Separate synthetic approval, licensing review before reuse, provider-specific written permission and coverage proof. Private own accounts first; UK only if eligible and separately approved. | [Port §§1–2, 4–5](../proposals/sdd-bank-connections-actual-port.md) |
| B2 | Design only; no provider routes or schema; implementation paused | Owner-only authorization, mapping, manual posted refresh, review, recovery and disconnect remain unbuilt. Require I1–I2 including 2C, isolation, restricted worker login, custody and restore verification before live use. | [Port §§3–5](../proposals/sdd-bank-connections-actual-port.md) |
| S1 | Deferred: contractor bill instalments | Require evidence of recurring cost/errors. Preserve bill currency, reversals, links and cash-row exclusivity; no duplicate expense. | [PRD §8](../proposals/prd-bank-to-books.md) |
| S2 | Deferred: net invoice deposits and fees | Same evidence threshold. Require processor evidence for the fee, preserve the bank entry and ordinary exact matching. Neither settlement blocks shared work. | [PRD §8](../proposals/prd-bank-to-books.md) |

For bank access, the [Port package dependencies](../proposals/sdd-bank-connections-actual-port.md) apply **within that design only**.
No live route is verified. On 29 December 2026 Samuel approved the direction above
(PLAN-1 in [DECISIONS](DECISIONS.md)); R2-v1 (PLAN-2) was deployed with PLAN-4/5.
The R2-v2 prerequisite slice and owner recovery (PLAN-6) are on `main` as
`d009748`. R2-v2 confirmation is on `main` as `05fb0f8`; R3, H1 and import UX are
deployed in `283ea4e` containing `30b5715` (lint fix `361e062` restored green
CI/Deploy); RD-2 shipped in `2de4929` with CI/Deploy green. H2b Phases 1–4 are
deployed in `b97beb2` (with `a73b3b7` grant classification/migration record;
production migration applied to Neon on 2026-12-30).
Native connections remain paused. Remaining decisions are taken one at a time.
