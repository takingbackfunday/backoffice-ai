# SDD: Bank-to-books — Increment 1 (Correctness & In-Place Account-Month Evidence)

**Increment 1 · 2026-12-27 · Design baseline: `d90de63` · [PRD](prd-bank-to-books.md) · Builds on [Canonical statement evidence status](sdd-canonical-evidence-status.md)**

**Implemented A–D at `87a612b`.** §§2–5 own C1–C3 and the in-place M1–M5 contract. §1's audit, §6's deferrals and §7's release sequence describe the original increment. Follow [current status](../bank-to-books/STATUS.md) and the [roadmap](../bank-to-books/ROADMAP.md) instead of replaying these gates. For Slice D the implemented evidence breakdown and overlap versioning below take precedence over the earlier canonical proposal.

**Decision:** Accept **C1–C3** and **narrowed M1–M5 (in-place, no new screen)** as **four independently shippable, zero-migration release slices** (Slices A–D). Local implementation authorization applied to A–D only; deployment separate. R, H and S remain separate.

**Bank amendment · 29 Dec 2026:** [PRD §5](prd-bank-to-books.md) and the [bank connections SDD](sdd-bank-connections-actual-port.md) supersede off-code-only B1 and the earlier B2 sequencing. One validated Backoffice application signer for Enable Banking, separate owner consents and sessions, no owner-supplied private keys. The Port’s decisions are independent of Slice D’s numbering. No feed implementation or live access is authorized here.

---

### Local implementation notes

- **A — Receipt dates:** The match tolerance remains one day. For an imported transaction, search two days either side to detect competing debits. A receipt on 2 January could match purchases on both 1 and 3 January. For an inbound receipt, searching one day either side suffices.
- **B — Deletion:** Run `pnpm test:bulk-delete-postgres` with `BULK_DELETE_TEST_DATABASE_URL` set to a disposable loopback database ending in `_test`. The workflow also exercises the 200-entry limit.
- **C — Financial statements:** Refresh pending previews before issue. The new fingerprint includes matched amounts and changes for exact as well as partial movements. Both unexplained remainders and conflicting allocations block issue even with an old waiver. Stored snapshots keep their original rendering.
- **D — Review:** The appearance of overlapping closes changes the review version. With the same coverage tier, changing owner attestation to bank reconciliation updates the label without reopening the review.

**Owner decision · 27 December 2026:** Skip the PRD §9 walkthrough and proceed to [Increment 2 planning](sdd-bank-to-books-increment-2.md). No time savings were measured. Keep the in-place screens.

**Follow-on designs · 28–30 December 2026.** These take precedence over historical sequencing for their respective scopes. Increment 2 checks submitted CSV evidence. The Port owns outstanding feed I1–I2 requirements including external identity, currency validation and fetch retries. This table records design boundaries, not deployment status.

| Governing design | Scope after Increment 1 |
|---|---|
| [Increment 2 — automatic check](sdd-bank-to-books-increment-2.md) | Eligible CSV comparisons without a close; source evidence and erasure. |
| [R2a — movement safeguards](sdd-bank-to-books-r2a.md) | Writer, proposer and reader parity; not the owner confirmation UI. |
| [R1a/b — transaction views](sdd-bank-to-books-r1a.md) | Same-line filters and matching totals supersede parent-only totals when line filters apply; saved views preserve scope. |
| [R3 — saved rules](../specs/sdd-mcp-saved-rules.md#shared-evaluation-and-app-behavior) and [R4–R5 backlog](#8-rules-backlog) | The mapped Description stays editable. Rules Health and Payee offers in Monthly Review are proposed extensions, separate from Transactions. |
| [H2a — export safeguards](sdd-bank-to-books-h2a.md) | Withholding and business scope, not handoff versioning. |
| [Bank connections — Port](sdd-bank-connections-actual-port.md) | Review the foundation separately from each adapter, the reverse file-overlap extension and each live pilot. |

## 1. PRD review verdicts & scope decision

Historical audit at `d90de63`. Numbered PRD line citations in the original slices and R/H rows refer to the 27 December snapshot, before the bank amendment. Use PRD requirement IDs for the current text.

| Group | Verdict | Existing coverage | Value / Effort | Dependencies & counterevidence | Smallest release worth shipping |
|---|---|---|---|---|---|
| **C (C1–C3)** | **Accept** (3 independent fixes) | None of C1–C3 fixed at `d90de63`; all 3 reproduced in source review and worse than stated (see Slices A–C). | High integrity / M each (0 migrations) | No redesign; C1 is prerequisite for presenting automatic receipt links as reliable evidence (PRD §3). | Ship C1, C2, and C3 as three separate PRs/releases (Slices A, B, C). |
| **M (M1–M5)** | **Narrow** (in place; separate upload evidence) | The baseline had four coverage tiers, `reconcilePeriod()`, account-scoped Transactions, Upload and return links but no `statementEvidence` breakdown. | High clarity / M (0 migrations) | File uploads never create Tax Close `StatementLine` rows. The original ledger alone could not identify a missing source line. Increment 2 supplies separate eligible CSV evidence. | Slice D added basis-aware copy, overlap handling, account/month links, full-result totals, period preview and exact receipt navigation. The owner waived the walkthrough. |
| **I (I1–I2)** | Preserve file protections; feed identity belongs to the Port | `dedup.ts` handles repeated rows, original-hash memory and locked rechecks. | High for feeds / M–L (tracked migration) | File hashes embed local account IDs. They cannot prove a bank identity after relinking or resolve changed descriptions. | Port §§3–5: scoped identities, per-row decisions, currency checks, commit receipts and replay in both directions. No silent fuzzy merge. |
| **B (B1–B2)** | Two separately gated integrations | The attended Browser Use worker stays independent; live completeness unverified. | High effort: two adapters, vault and staging | Owner isolation, recovery, read-only consent and written permission per live stage. No hosted BYO keys. | SimpleFIN Bridge with fixtures first. Enable Banking independently under the platform signer policy. See Port §4. |
| **R (R1–R3)** | **Narrow & defer** (3 separate later slices) | R1: split expansion (`ledger-lines.ts`), split-aware `projectId` only. R2: `proposeMovementMatches` + MCP `applyMovementMatch`. R3: MCP `saved-rule-simulation.ts`, `/rules` predicate preview + static conflicts, Review offers behind unreleased `REVIEW_RULES_ENABLED`. | Medium / S–L per item | **R1 bug found:** `/api/transactions` `categoryId` filters parent only (broken on splits); `LedgerLine` lacks currency. **§10.3 R2 hazard:** `MovementMatch.closeId` is required (`Cascade`); overlapping closes can duplicate legs, which Financial Statements (`load.ts:505`) silently drop; `applyMovementMatch` lacks close-status and period-lock guards; proposer emits split legs that fail `409 HAS_SPLITS`. **R3:** `Transaction.description` is mutable and sole copy (`rawDescription = description` everywhere). | Later independent slices: (R1a) same-line split filter + line-level currency totals before saved views; (R2a) harden `applyMovementMatch` guards + exclude split legs from proposer before any web confirm UI (keep close-scoped); (R3a) decide/enable `REVIEW_RULES_ENABLED` + port MCP win/shadow counts to `/rules` before any `rawDescription` migration. |
| **H (H1–H2)** | **Narrow & defer** (follow-on after Increment 1) | H1: `preview.classified` is already computed and persisted in `FinancialStatementSnapshot.payload`. H2: split-aware project filtering works; notes are not exported. | Medium–High / S (H1 live + H2 count fix) to M (H2 versioning) | **§10.3 H1 limit:** snapshots omit `description`, `receipts`, `bills`, and `NonCashItem` details — cannot show receipts from an old snapshot without live joins. Legacy vs. current same-name categories already separate in data but look identical in UI. **§10.3 H2 leak:** `finance-report.ts:351-352` copies parent `receiptCount` (and bill/invoice flags) onto every split line (double-counted & misattributed; `Receipt` has no `splitId`). No saved export versioning exists (`EXPORT_WARNINGS[2]`). | Small follow-on PRs: (H1) live + snapshot classified-line drill-down with `(legacy)` suffix and explicit “live evidence / not in snapshot” labels; (H2a) fix split `receiptCount` double-count & add business-only scope before (H2b) `FinanceExportSnapshot` versioning. |
| **S (S1–S2)** | **Defer both** | S1: `Bill.transactionId @unique` (1:1), no `BillPayment`, no `Bill.currency`, manual `PAID`, `VOID` bill blocks cash-row forever. S2: `InvoicePayment` exact-match only. | Conditional / M–L each (schema + invariants) | Zero pilot frequency data exists to pick S1 vs. S2 (PRD §1, §8, §9). S1 requires `BillPayment` migration + `assertCashRowUnlinked` rewrite; S2 requires syncing 7 SQL CTEs (`studio-kpis.ts`) + `invoice-status.ts` + synthetic non-cash FS items, or relaxing split exclusivity. | Defer until owner/pilot data establishes frequency and cost of errors for one settlement pattern. |

### Owner decisions — 2026-12-27

1. **Statement coverage:** Keep enabled. Verified `STATEMENT_INTERVAL_COVERAGE_ENABLED=1` on the production web machine. No flag change needed for Slice D. Older imports may lack headers; unknown coverage is not proof of missing transactions.
2. **Reconciliation:** Run available checks automatically. Ask owners to investigate exceptions, not to confirm each import. Formal verification stays in Tax Close.
3. **Bank pilot (historical):** Monzo, Chase and N26 were proposed for evaluation before implementation. **Superseded 29 Dec:** own eligible accounts first (Chase US and N26 Germany), then one invited UK owner if permitted and supported (Monzo or Revolut to confirm). No Lunch Flow, Actual-client prerequisite or worker benchmark. Require a closed statement and subsequent refresh per bank before claiming coverage.
4. **Settlements:** The owner estimates that contractor instalments and net-of-fee invoice deposits are equally rare. Defer both until measured frequency or error cost justifies prioritising one.

### Slice D acceptance criteria — everyday imports

```text
Eligible file import -> Check available evidence
                   |-- Checks pass  -> Done; name the check that passed
                   |-- Discrepancy  -> Show the difference and where to investigate
                   `-- No evidence  -> Explain the limit without requiring action
```

- **Feeds (29 Dec):** Require owner review before posting. A committed entry contributes observed ledger activity, never its own CSV evidence, automatic check or reconciliation. A subsequent real statement can still show differences.
- **Passing checks:** No extra confirmation, mandatory monthly task or Tax Close creation. A matching statement total does not prove every line matched. Date coverage alone does not prove completeness.
- **Discrepancy:** Surface actionable differences in existing views. In Tax Close, show unmatched lines even when the net difference is zero. Opening the preview must not change verification status.
- **Insufficient evidence:** Distinguish unavailable comparisons from failed checks. Never label an import bank-reconciled solely because it succeeded.
- **Increment 2 design:** Preserve original statement lines separately from editable transactions so later edits and deletions can be compared against the source. Define overlapping import handling, deduplication and interaction with manual Tax Close edits before implementation. Increment 1 uses existing evidence only.

---

## 2. Slice A — C1 · Trustworthy receipt auto-linking

**Zero migration. Independently shippable. Prerequisite for presenting automatic links as verified matches (PRD §3, §10).**

### Root cause at `d90de63`
Two separate auto-linkers repeat the same defects:
1. `matchReceiptTransactions(userId, newTxIds)` (`src/lib/receipt-matching.ts:27-106`): matches on `Math.abs(toDisplay(tx.amount))` ≤ `0.01` (ignores credit vs. debit sign), never selects `Account.currency` or reads `ExtractedReceiptData.currency`, skips date checking when `data.date` is absent, breaks on the first arbitrary DB row without bidirectional uniqueness, allows `NaN` totals to bypass `amountDiff > 0.01` (`NaN > 0.01 === false`), includes `PROCESSING`/`INVOICED` receipts (`status: { not: 'FAILED' }`), and writes with an unconditional `prisma.receipt.update({ where: { id } })` that can overwrite a concurrent manual link.
2. `maybeAutoLink(receiptId, userId, senderTrust, data)` (`src/lib/inbound-receipts/service.ts:278-308`): duplicates abs-amount, no-currency, first-candidate-wins, and unconditional-update defects, and `processInboundEmail` (`:366-383`) creates and links email attachments sequentially — so two identical €63 attachments in one email arbitrarily link the first before the second exists.

### Contract
Extract one shared normalizer + pure graph selector in `src/lib/receipt-matching.ts` and call it from **both** `matchReceiptTransactions` and `inbound-receipts/service.ts` (`maybeAutoLink`):

```ts
export interface AutoLinkCandidateTx {
  id: string
  amountCents: number          // signed integer cents via toCents(tx.amount); debits < 0
  date: string                 // YYYY-MM-DD (UTC calendar day via day() from src/lib/domain/scope.ts)
  currency: string | null      // normalized strict 3-letter ISO 4217 uppercase
}

export interface AutoLinkCandidateReceipt {
  id: string
  status: ReceiptStatus
  totalCents: number | null    // strict positive integer cents; invalid/non-finite/<=0 => null
  date: string | null          // strict calendar-valid YYYY-MM-DD only
  currency: string | null      // normalized strict 3-letter ISO 4217 uppercase
}

export interface AutoLinkPair { receiptId: string; transactionId: string }

export function toAutoLinkCandidateReceipt(row: {
  id: string
  status: ReceiptStatus
  extractedData: unknown
}): AutoLinkCandidateReceipt

export function selectUniqueReceiptAutoLinks(
  transactions: readonly AutoLinkCandidateTx[],
  receipts: readonly AutoLinkCandidateReceipt[],
): AutoLinkPair[]
```

| Rule | Invariant |
|---|---|
| **Eligibility** | Receipt must have `transactionId: null` and `status` in `['NEEDS_REVIEW', 'READY']` (exclude `FAILED`, `PROCESSING`, `INVOICED`). Transaction must belong to `userId` and have `receipts: { none: {} }`. |
| **Strict normalization (`extractedData` security boundary)** | `extractedData` is untrusted JSON (OCR output or owner `PATCH` `z.record(z.unknown())`). `total`: accept only finite `typeof v === 'number'` converted via `toCents(money(String(v)))` or `typeof v === 'string'` parsed via `parseAmount(v, false)` (`src/lib/amount.ts`); reject booleans (`true`/`false`), objects, arrays, `NaN`, `Infinity`, and `<= 0` → `null`. `currency`: accept only `typeof v === 'string'` matching `/^[A-Z]{3}$/` after `.trim().toUpperCase()` (reject raw symbols like `"$"`, `"€"`, `"£"` to avoid ambiguity — degrade to owner review). Apply the same currency validator to `Account.currency`. |
| **Sign (debit-only)** | Only negative bank entries (`tx.amountCents < 0`) qualify for positive expense receipts (`receipt.totalCents > 0`). Credits (`tx.amountCents >= 0`), refunds, and non-positive receipt totals are excluded. |
| **Required calendar-valid date** | `receipt.date` must match `/^\d{4}-\d{2}-\d{2}$/` **and** survive a UTC round-trip (`new Date(s + 'T00:00:00.000Z').toISOString().slice(0, 10) === s`, rejecting rollovers like `2026-02-30`). Calendar-day distance `|daysDiff(tx.date, receipt.date)| <= 1`. Missing or invalid date never auto-links. |
| **Amount tolerance** | `Math.abs(Math.abs(tx.amountCents) - receipt.totalCents) <= 1` (±1 cent integer comparison). |
| **Full-universe bidirectional uniqueness (both callers)** | Load **all** unlinked eligible receipts for `userId` (date filtering is in memory because receipt dates live inside `extractedData` JSON) AND **all** unlinked eligible transactions for `userId` within the UTC search envelope (±2 days for transaction targets, ±1 day for receipt targets) — not just `newTxIds` or the single inbound receipt. In `processInboundEmail`, persist **all** attachments/receipts from the email first, then run auto-linking once for the batch. Build the full bipartite compatibility graph and select `(r, t)` **if and only if** `deg(r) === 1` AND `deg(t) === 1`, restricting final writes to pairs touching the caller’s target IDs (`newTxIds` or the newly created inbound receipt IDs). |
| **Race-safe write (prevents both receipt overwrite and 2-receipts-1-tx race)** | `Receipt.transactionId` intentionally has no `@unique` constraint because manual `PATCH /api/receipts/[id]` permits attaching multiple receipts to one transaction (1:1 is an **auto-link policy**, not a schema constraint). Because two concurrent `updateMany` calls on *different* receipts targeting the *same* transaction have no write-write conflict even under `Serializable`, commit each selected pair sorted by `transactionId` inside a `$transaction`: (1) lock the target `Transaction` row via `SELECT id FROM "Transaction" WHERE id = $1 FOR UPDATE` (reusing `lockRows` in `src/lib/domain/scope.ts:55-60`), (2) re-verify `receipt.count({ where: { transactionId: pair.transactionId } }) === 0`, (3) execute `receipt.updateMany({ where: { id: pair.receiptId, userId, transactionId: null, status: { in: ['NEEDS_REVIEW', 'READY'] } }, data: { transactionId: pair.transactionId } })` and ignore/skip if `count !== 1`. |
| **Historical links & inbound gate** | Never modify, unlink, or re-evaluate existing `receipt.transactionId !== null` rows. Inbound email retains its `senderTrust === 'OWNER_VERIFIED'` gate before invoking the shared selector. |

---

## 3. Slice B — C2 · Atomic transaction bulk deletion

**Zero migration. Independently shippable. Full undo stack out of scope.**

### Root cause at `d90de63`
`useBulkSelect.confirmBulkDelete` (`src/components/transactions/hooks/use-bulk-select.ts:37-62`) fires parallel `Promise.allSettled(ids.map(id => fetch('/api/transactions/' + id, { method: 'DELETE' })))`, discards server error payloads, unconditionally clears `selectedIds`, shows no post-delete count, and fires without a confirmation dialog (`BulkDeleteBar` deletes directly). `DELETE /api/transactions/[id]` (`src/app/api/transactions/[id]/route.ts:92-109`) checks only `invoicePayment: null, securityDepositEvent: null, bill: null` — it has no app-level period-lock check (relying solely on `docs/sql/period-lock-guard.sql` triggers), silently cascades `TransactionSplit` (which in turn cascades `EscrowEntry`), silently unlinks `Receipt`, blocks permanently on voided `InvoicePayment` rows (`voidedAt !== null` still keeps `transactionId` on `payments/[paymentId]/route.ts:90`), and silently orphans non-FK rows (`AllocationSet`, `MovementMatch`, `StatementLine`, `FixedAssetSource`, `TimingItem`, `PropertyChangeIntent`, `MaintenanceRequest`).

### Contract

#### Shared service: `deleteOwnedTransactions(tx, userId, rawIds, confirmCascade?)` (`src/lib/transactions/delete-transactions.ts`)
Returns a discriminated union `{ ok: true; deletedIds: string[]; deletedCount: number; unlinkedReceiptCount: number } | { ok: false; code: 'BULK_DELETE_BLOCKED' | 'CONFIRMATION_STALE'; blockers: DeleteBlocker[]; cascadeCounts?: { splitCount: number; receiptCount: number } }` (never throws `DomainError` / `missing()` so each route controls its exact HTTP status and envelope).

Inside one `prisma.$transaction(..., { isolationLevel: 'Serializable' })` (with one automatic retry on Prisma `P2034` serialization conflict):
1. Acquire shared period-lock gate: `await acquirePeriodLockGate(tx, userId, false)` (`src/lib/period-locks/guard.ts:20`, `exclusive = false`).
2. Load all owned rows `where: { id: { in: uniqueIds }, account: { userId } }` including `date`, `description`, `amount`, `bill: { select: { id: true } }`, `invoicePayment: { select: { id: true, voidedAt: true } }`, `securityDepositEvent: { select: { id: true } }`, `_count: { select: { splits: true, receipts: true } }`.
3. **Missing / foreign check:** Any requested ID not in the owned set adds `{ id, code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' }` (indistinguishable for foreign vs. deleted IDs). All subsequent blocker queries run strictly on `ownedIds` (never unvalidated foreign IDs).
4. **App-level period-lock check (unconditional, matching `splits-service.ts:221`):** Read `const through = await lockedThrough(tx, userId)` (`guard.ts:25`); every owned row with `day(row.date) <= through` (using `day` from `src/lib/domain/scope.ts:7`) adds `{ id, code: 'PERIOD_LOCKED', date, message: periodLockedMessage(date) }`.
5. **Linked-record & orphan-prevention blockers (run in parallel inside `tx` on `ownedIds`):**

   | Blocking record | Exact Prisma query / condition | Blocker code | Message |
   |---|---|---|---|
   | Bill | `row.bill !== null` (`Bill.transactionId`) | `LINKED_BILL` | `Linked to a bill. Unlink or correct the bill first.` |
   | Active invoice payment | `row.invoicePayment !== null && row.invoicePayment.voidedAt === null` | `LINKED_INVOICE_PAYMENT` | `Linked to an active invoice payment. Void the payment first.` |
   | Security deposit | `row.securityDepositEvent !== null` | `LINKED_DEPOSIT` | `Linked to a security deposit event.` |
   | Tax Close movement match | `tx.movementMatch.findMany({ where: { userId, OR: [{ fromTransactionId: { in: ownedIds } }, { toTransactionId: { in: ownedIds } }] } })` | `LINKED_MOVEMENT_MATCH` | `Part of a saved transfer or card-settlement match in Tax Close.` |
   | Active Tax Close allocation | `tx.allocationSet.findMany({ where: { userId, transactionId: { in: ownedIds }, isActive: true } })` | `LINKED_ALLOCATION` | `Has an active Tax Close allocation.` |
   | Statement line link | `tx.statementLine.findMany({ where: { userId, transactionId: { in: ownedIds } } })` | `LINKED_STATEMENT_LINE` | `Linked to a Tax Close statement line.` |
   | Timing item clearance | `tx.timingItem.findMany({ where: { clearedTransactionId: { in: ownedIds }, period: { userId } } })` | `LINKED_TIMING_ITEM` | `Referenced by a Tax Close timing item.` |
   | Fixed asset source | `tx.fixedAssetSource.findMany({ where: { userId, transactionId: { in: ownedIds } } })` | `LINKED_FIXED_ASSET` | `Linked to a fixed asset record.` |
   | Escrow reserve entry (via split) | `tx.escrowEntry.findMany({ where: { sourceSplit: { transactionId: { in: ownedIds } } }, select: { sourceSplit: { select: { transactionId: true } } } })` | `LINKED_ESCROW` | `Has split lines tied to an escrow reserve entry.` |
   | Active maintenance request | `tx.maintenanceRequest.findMany({ where: { transactionId: { in: ownedIds }, status: { not: 'CANCELLED' }, unit: { propertyProfile: { project: { userId } } } } })` | `LINKED_MAINTENANCE` | `Linked to a maintenance request.` |
   | Pending property change | `tx.propertyChangeIntent.findMany({ where: { userId, transactionId: { in: ownedIds }, state: 'PENDING' } })` | `LINKED_PENDING_CHANGE` | `Has a pending property reassignment.` |

   *(Inactive `AllocationSet` (`isActive: false`) and `CANCELLED` maintenance requests are historical logs and do not permanently lock deletion.)*
6. **All-or-nothing refusal:** If `blockers.length > 0`, return `{ ok: false, code: 'BULK_DELETE_BLOCKED', blockers }` — **zero rows deleted**.
7. **Cascade confirmation check (`confirmCascade`):** Compute server-side `actual = { splitCount, receiptCount }` across `ownedIds`. When called from bulk-delete and (`actual.splitCount > 0 || actual.receiptCount > 0`), if `confirmCascade` is missing or `confirmCascade.splitCount !== actual.splitCount || confirmCascade.receiptCount !== actual.receiptCount`, abort without deleting and return `{ ok: false, code: 'CONFIRMATION_STALE', blockers: [], cascadeCounts: actual }` so the client refreshes the confirmation dialog instead of performing an unconsented split cascade or receipt unlink.
8. **Voided-payment cleanup & asserted per-row delete:**
   - Unlink any **voided** `InvoicePayment` rows (`tx.invoicePayment.updateMany({ where: { transactionId: { in: uniqueIds }, voidedAt: { not: null } }, data: { transactionId: null } })`) so voided payments do not dead-end deletion (consistent with `cash-row-exclusivity.ts:25`).
   - Delete `InvoicePaymentSuggestion` rows (`deleteMany({ where: { transactionId: { in: uniqueIds } } })`).
   - Delete each transaction **individually** (`tx.transaction.delete({ where: { id, account: { userId }, invoicePayment: null, securityDepositEvent: null, bill: null } })`) so any concurrent link race throws `P2025` and rolls back the entire `$transaction` (never a blind `deleteMany` with an assumed count).

#### HTTP routes & response envelopes

| Route | Request | Status & Envelope |
|---|---|---|
| **`POST /api/transactions/bulk-delete`** (`authedRoute`) | `{ ids: string[] (1..200), confirmCascade?: { splitCount: int>=0, receiptCount: int>=0 } }` (`.strict()`) | **`200`**: `ok({ deletedCount, deletedIds, unlinkedReceiptCount })`<br>**`400`**: Zod schema validation error via `authedRoute`<br>**`409`**: `conflict(msg, { data: { deletedCount: 0, blockers, cascadeCounts }, meta: { code: 'BULK_DELETE_BLOCKED' \| 'CONFIRMATION_STALE' } })` — **bulk never returns `404`** (missing/foreign IDs surface as `NOT_FOUND` blockers in `409`). Catch DB period-lock trigger errors (`lockedDateFromError`) and exhausted `P2034` into this same `409` envelope. |
| **`DELETE /api/transactions/[id]`** (`authedRoute`) | Path `id` | Reuses `deleteOwnedTransactions(tx, userId, [id])` (skipping `confirmCascade` for single-row backwards compatibility): preserves existing `400 'Transaction not found'` when `NOT_FOUND`, returns `409` `conflict(blocker.message, { data: { blockers }, meta: { code: blocker.code } })` for any blocker, `200 ok({ deleted: true })` on success. |

#### Client UX (`use-bulk-select.ts`, `bulk-delete-bar.tsx`)
- **Confirmation dialog:** `"Delete N"` opens an accessible confirmation dialog showing count, date span, and exact split/receipt counts (`splitCount` / `receiptCount` derived from `localRows`, echoed as `confirmCascade`).
- **Refusal (`409 BULK_DELETE_BLOCKED`):** Delete zero rows locally, **preserve `selectedIds`**, display each blocked entry (date, description, blocker message), and provide `"Deselect blocked (K)"` so the owner can intentionally retry the unblocked entries. On `409 CONFIRMATION_STALE`, update dialog counts from `data.cascadeCounts` and require fresh confirmation.
- **Success (`200`):** Remove `deletedIds` from `localRows`, decrement `total` by exact `deletedCount`, clear `selectedIds`, exit select mode, and show a text status banner (`"Deleted N transactions."`, noting unlinked receipts if `> 0`).
- **Lost response / network failure (PRD §3 C2):** On network rejection, timeout, or `5xx`, **never** claim success and **never** auto-retry. Preserve `selectedIds`, display `"Connection lost while deleting. Some or all selected entries may already have been deleted — refresh before trying again."`, and offer `"Refresh list"` to reconcile against server state.

---

## 4. Slice C — C3 · Partial transfer remainders in Financial Statements

**Zero migration. Independently shippable. Preserves all previously issued snapshots byte-identically.**

### Root cause at `d90de63`
Tax Close (`src/lib/tax-close/report.ts:250-264, 333-340`) excludes only `matchedAmount` on each leg and emits `tx.cents - matched` as `'unmatched movement remainder'`. Financial Statements (`src/lib/financial-statements/load.ts:495-509`) validates `matchedCents` then discards it into `Map<string, 'TRANSFER' | 'CARD_SETTLEMENT'>`, so `classifyRows` (`classify.ts:144-148`) buckets the whole `−€110` as `TRANSFER`. `buildReadiness` (`readiness.ts:233-240`) checks only signed net `bucketTotals.UNCLASSIFIED !== 0` (`'UNCLASSIFIED'`, waivable) and signed net `TRANSFER + CARD_PAYMENT !== 0` (`'TRANSFER_RESIDUAL'`, waivable) — so a second opposite `+€10` remainder nets either bucket to `0` and hides both remainders. Furthermore, `statementInputFingerprints` (`service.ts:202`) and `inputsDigest` (`service.ts:450`) serialize only `[lineId, kind]`, omitting `matchedCents`.

### Contract

#### 1. Carry signed `matchedCents` end-to-end (`load.ts` → `preview.ts` → `classify.ts`)
Replace `ReadonlyMap<string, 'TRANSFER' | 'CARD_SETTLEMENT'>` on `StatementsEngineInput.movementMatchesByLineId` (`preview.ts:57`) and `ClassifyInput.movementMatchesByLineId` (`classify.ts:45`) with:

```ts
export interface MovementMatchInput {
  matchId: string
  kind: 'TRANSFER' | 'CARD_SETTLEMENT'
  matchedCents: Cents      // signed to match this leg's sign; 0 < |matchedCents| <= |row.amountCents|
  remainderCents: Cents    // signed: row.amountCents - matchedCents (0 when exact)
}
```
In `loadStatementInputs` (`src/lib/financial-statements/load.ts:495-509`):
- Retain existing validation (both legs in `txById`, unsplit, different accounts, same currency, opposite signs, `0 < matchedCents <= min(|from|, |to|)`, `legCounts.get(id) === 1`).
- **Explicit one-leg-in-scope boundary:** When only one leg’s account is in `set.accountIds`, `txById` omits the absent leg and the match is skipped (same as today), because the absent leg’s currency/splits/duplicate-match validity cannot be verified inside scope. Document this scope asymmetry explicitly and pin it in `classify.test.ts` / `preview.test.ts`.
- Store signed `matchedCents`: `fromSigned = fromCents < 0 ? -matchedCents : matchedCents`, `toSigned = toCents < 0 ? -matchedCents : matchedCents`, and `remainderCents = legCents - legSigned`.

#### 2. Portion-level matched-budget partitioning in `classifyRows` (`src/lib/financial-statements/classify.ts`)
- **Warning codes:** Add **both** `'PARTIAL_MOVEMENT_REMAINDER'` and `'CONFLICTING_MOVEMENT_ALLOCATION'` to `StatementWarningCode` (`src/lib/financial-statements/types.ts:69-82`) **and** add `'classify'` entries for both to the exhaustive `WARNING_STEP: Record<StatementWarningCode, StatementStep>` map (`src/lib/financial-statements/readiness.ts:40-54`). Emit them both on the affected `ClassifiedLine.warnings` and as `ClassifyWarning` entries in `ClassifyResult.warnings`.
- **Unallocated row with `MovementMatchInput`:**
  1. Emit matched leg: `{ amountCents: match.matchedCents, bucket: match.kind === 'TRANSFER' ? 'TRANSFER' : 'CARD_PAYMENT', rule: 2, groupId: null, groupName: null, categoryId: null, categoryName: null, warnings: [] }`.
  2. If `match.remainderCents !== 0`, emit a separate remainder line: `{ amountCents: match.remainderCents, bucket: 'UNCLASSIFIED', rule: 2, groupId: null, groupName: null, categoryId: null, categoryName: null, unclassifiedReason: 'UNCLASSIFIED', warnings: ['PARTIAL_MOVEMENT_REMAINDER'] }`. (Matches Tax Close `report.ts:333-340`: unresolved unless separately supported.)
- **Allocated row with `MovementMatchInput` (parity with Tax Close `report.ts:278-285`):**
  - Tax Close accepts an allocation on a matched leg when its `excluded` portion covers the matched amount (e.g., `−€10` expense + `−€100` excluded on a `−€110` matched leg) and rejects the allocation when its `excluded` portion cannot cleanly reconcile with `matchedCents` (avoiding double-counting or dropping supported expense portions).
  - Track a per-row matched budget `remainingMatchedAbs = Math.abs(match.matchedCents)` across allocation fallthrough portions (`excluded` / `unresolved`) and the row residual (`classify.ts:204-229`):
    - Non-fallthrough Rule-1 portions (`rent_income`, `expense`, `refundable_deposit`) classify normally via Rule 1.
    - If total same-sign fallthrough (`excluded` + `unresolved` + `residual`) cannot cover `Math.abs(match.matchedCents)` (meaning Rule-1 portions claim cents already claimed by the movement match), fail closed: reject the conflicting combination and emit the whole row as `UNCLASSIFIED` (`rule: 2`, `warnings: ['CONFLICTING_MOVEMENT_ALLOCATION']`).
    - Otherwise, each fallthrough amount consumes `take = min(|amount|, remainingMatchedAbs)` (preserving sign) as `TRANSFER`/`CARD_PAYMENT` (`rule: 2`), and any leftover `amount - take` emits as `UNCLASSIFIED` (`rule: 2`, `warnings: ['PARTIAL_MOVEMENT_REMAINDER']`).
- **Bucket-tie & rendering invariants:** `Σ emittedLines.amountCents === row.amountCents` holds at both portion and row level (`classify.ts:256-261`). Because matched and remainder lines share `transactionId` and `splitId: null`, verify `render-xlsx.ts` / `income-statement.ts` iterate classified lines directly rather than keying a `Map` by `transactionId`.

#### 3. Non-offsettable readiness & comparative P&L (`preview.ts`, `readiness.ts`, `comparative-pnl.ts`, `balance-sheet.ts`)
- **Plumbing in `preview.ts` → `readiness.ts`:**
  - Compute from current-period `classified.lines`:
    - `unclassified: { count: number; absCents: Cents }` over lines where `bucket === 'UNCLASSIFIED'`
    - `partialMovementRemainders: { count: number; absCents: Cents }` over lines whose `warnings` includes `'PARTIAL_MOVEMENT_REMAINDER'`
  - Pass both on `ReadinessInput` (`readiness.ts:127-145`) and add optional `lineCount?: number` on `Blocker` (`types.ts:638-646`).
  - Update the existing **`'UNCLASSIFIED'`** blocker (`readiness.ts:233-235` — keep exact code `'UNCLASSIFIED'` to preserve stored waiver keys!) to trigger whenever `unclassified.count > 0` (never signed net `bucketTotals.UNCLASSIFIED !== 0`) and report `amountCents = unclassified.absCents` + `lineCount = unclassified.count`.
  - When `partialMovementRemainders.count > 0`, mark `'UNCLASSIFIED'` non-waivable (`waivable = false`) — or emit a dedicated non-waivable `'PARTIAL_MOVEMENT_REMAINDER'` blocker — so two opposite `−€10` / `+€10` remainders always block readiness (`count === 2`, `absCents === 2000`) and can never offset or be silently waived away.
- **Comparative P&L (`src/lib/financial-statements/comparative-pnl.ts:85`):** Add optional `unclassifiedCount` and `unclassifiedAbsCents` derived from `priorLines` so prior-year opposite remainders do not display as `0` (optional so stored historical snapshot payloads remain compatible).
- **Balance Sheet attribution (`src/lib/financial-statements/balance-sheet.ts:546-547`):** Keep signed! Changing attribution to absolute values would break the `Σ components === Δ` balance-sheet identity; `subjects.transactionIds` already surfaces both legs.

#### 4. Fingerprints, snapshots, and workbook boundary
- Update `movements` in **both** `statementInputFingerprints` (`service.ts:202`) and `buildSnapshotPayload` `inputsDigest` (`service.ts:450`) to serialize `[lineId, match.matchId, match.kind, match.matchedCents, match.remainderCents]` explicitly sorted by `lineId`.
- Previously issued `FinancialStatementSnapshot` rows render stored JSON payloads verbatim (`statements-export/route.ts`) and remain **byte-identical**. Live previews of sets containing partial matches will change hash on release; note this in release notes.
- **Third consumer (`src/lib/mcp/finance-report.ts`):** The accountant workbook is label-based and never reads `MovementMatch` (it already emits `EXPORT_WARNINGS` noting it is not bank-matched). Keep it outside Slice C and address alignment only under H2.

---

## 5. Slice D — Narrowed M1–M5 · In-place account-month evidence, links, and read-only reconciliation preview

**Zero migration. Zero new destination screens. Independently shippable (keep M5 copy `"attached"` until Slice A ships).**

Slice D implements the smaller in-place alternative from PRD §10.2. The owner waived the walkthrough; a dedicated account-month destination still needs evidence of benefit.

### Hard stop-line
- **M3 boundary:** File imports never create Tax Close `StatementLine` rows. Without a close, use [Increment 2](sdd-bank-to-books-increment-2.md) when eligible CSV evidence exists; otherwise explain the unavailable basis without inventing a balance or missing line.
- **No mutation on open:** Opening Transactions, Monthly Review, Receipts, or Tax Close period detail creates no review, close, attestation, ledger entry, or lock.

### D1 · Canonical evidence breakdown, overlapping-close chooser, and flag-off honesty (M2, A4)
1. **Implement [`sdd-canonical-evidence-status.md`](sdd-canonical-evidence-status.md) verbatim:**
   - Fix `statementMonthPrecedence` (`src/lib/domain/observed-coverage.ts:66-70`) to strict order `MISMATCHED (3) > RECONCILED (2) > OWNER_ATTESTED (1) > NEEDS_REVIEW/UNVERIFIED (0)` and add deterministic `orderBy: [{ closeId: 'asc' }, { period: 'asc' }, { id: 'asc' }]` to `loadTierEvidence` (`:157-160`).
   - Add optional `statementEvidence: { months, bankReconciled, ownerAttested, mismatched, unresolved }` preserving legacy `statementIntervalTier` untouched. Reserve `"Bank-reconciled"` strictly for `months > 0 && bankReconciled === months && mismatched === 0`.
2. **Surface overlapping closes (`observed-coverage.ts`, `review-coverage-card.tsx`, PRD line 79, A4):**
   - In `loadTierEvidence`, collect all `{ closeId, periodId, period, status }` rows per `(accountId, month)` **before** precedence collapse.
   - Whenever `> 1` distinct `closeId` covers the same `(accountId, month)` — **even if both have the same status** (e.g., two `RECONCILED` closes) — attach optional `overlappingCloses: { closeId: string; periodId: string; period: string; status: PrismaStatementPeriodStatus }[]` on `AccountObservedCoverage`.
   - `ReviewCoverageCard` groups overlaps by month, renders `"Multiple Tax Closes cover <month> — choose a close before viewing close-specific figures"`, and links each close individually (never combining totals or silently selecting one).
3. **Single flag-off mechanism (`evidenceBasisUnavailable`, PRD line 77, A4):**
   - When `statementIntervalCoverageEnabled()` is `false`, `getObservedCoverage` sets `evidenceBasisUnavailable: true` and **omits** `statementIntervalTier`, `statementInterval`, `statementEvidence`, and `overlappingCloses` (never emits zero counts that read as missing statements).
   - `ReviewCoverageCard` checks `account.evidenceBasisUnavailable === true` and renders **`"Basis unavailable"`** with `"Statement coverage evidence is disabled in this environment"` and **suppresses `"Upload a statement"`** (no misleading upload prompt).
4. **Archived accounts & lookalikes (PRD lines 62, 81, A1, A6):**
   - Extend `ownedAccounts()` (`src/lib/domain/scope.ts:31-32`) to select `archivedAt`, `type`, `bankAccountHint`, and `institution: { select: { name: true } }`.
   - Display `name · institution · currency` + distinguishing reference (`bankAccountHint?.trim() || accountRef(accountId)`) on Bank Accounts and Review Coverage Card. When `archivedAt !== null`, keep history links active, disable/hide `"Upload a statement"`, and show `"Archived account — restore in Bank Accounts before importing."`.
5. **All schema, projection, and MCP catalog layers to update (no silent `.strip()` or strict-parse crashes):**
   - `src/lib/domain/review-schemas.ts:317-331` (`ReviewDetailSchema` coverage object is `.strip()` — add optional `statementEvidence`, `overlappingCloses`, `evidenceBasisUnavailable`, `archivedAt`, `institutionName`, `accountRef`).
   - `src/lib/domain/review-service.ts:119-127, 209-217` (`reviewReadSnapshot` must project the new optional fields; include `overlappingCloses` count/ids in `coverageFingerprint` so an appearing overlap updates `preparedVersion`).
   - `src/lib/mcp/output-schemas.ts:669-684` (`reviewCoverageRow`), `src/lib/domain/review-read-schemas.ts:198` (`statusCoverageRow` is `z.strictObject` — either add the optional fields explicitly or omit them in the status mapper so validation never throws), `src/lib/mcp/__fixtures__/finance-catalog-baseline.json`, `src/lib/mcp/finance-catalog-contract.test.ts`, and `docs/finance-mcp.md`.
   - `docs/feature-flags.md`: document `REVIEW_PILOT_ENABLED` (default-on kill switch `!== '0'`) and `STATEMENT_INTERVAL_COVERAGE_ENABLED` (default-off opt-in `=== '1'`).

### D2 · Shared transaction filter, SSR date fix, parent-basis totals, and `safeReturnTo` (M1, M4, A1, A5, A6)
1. **Shared date-range & `where` builder (`src/lib/transactions/query.ts`):**
   - Extract `parseCalendarDateRange(dateFrom, dateTo)` enforcing strict round-trip `YYYY-MM-DD`, rejecting invalid dates or `dateFrom > dateTo` (`400` in API / `FilterAlert` in SSR — fixing today’s `new Date('garbage')` 500), and computing UTC half-open bounds (`>= dateFromT00:00:00.000Z` and `< nextUtcDay(dateTo)T00:00:00.000Z`, eliminating server-local `setHours` drift on month-end entries, PRD A5).
   - Extract `buildTransactionWhere(userId, filters)` and use it in **both** `src/app/transactions/page.tsx:79-84` (fixing SSR ignoring `dateFrom`/`dateTo`) and `GET /api/transactions` (`src/app/api/transactions/route.ts`).
2. **Full-result signed totals by currency (`totalsByCurrency`) — explicit parent-basis rule:**
   - Run Prisma `transaction.groupBy({ by: ['accountId'], where, _sum: { amount: true }, _count: { _all: true } })` across the **entire** filtered set (not the 200-row page!), map each `accountId` to owned `Account.currency` (including archived accounts), and sum per currency via `decimal.js` (`src/lib/money.ts`) into `totalsByCurrency: { currency: string; netActivity: string; entryCount: number }[]`.
   - **Split-filter rule:** With no line filter, count each split bank entry once at its parent amount. With `projectId`, `categoryId` or `categoryGroupId`, [R1a §3](sdd-bank-to-books-r1a.md) supersedes the original hide-totals fallback: show matching portions by currency, never the full £100 parent for a £30 Project A split.
   - Thread `initialTotalsByCurrency` from `src/app/transactions/page.tsx` and `meta.totalsByCurrency` from `GET /api/transactions` through `src/components/transactions/transaction-table.tsx` and `src/components/transactions/hooks/use-transaction-data.ts`. Label as **`"Observed net activity (N entries): +€150.00"`** — never `"Balance"`. Sync active filter params to URL via `router.replace`.
3. **Hardened `safeReturnTo(value)` (`src/lib/safe-return-to.ts`):**
   - Lift `reviewReturnTo` out of `'use client'` `src/components/rules/rules-manager.tsx:21-26` into a shared pure module.
   - Validation rules: reject non-string, length `> 2048`, raw whitespace/backslash/control chars, `#` hashes, or `%2e`/`%2f`/`%5c` in pathname. Parse via `new URL(value, 'https://return.invalid')` and require `url.origin === 'https://return.invalid'`.
   - Route + query-key allowlist (rejects nested `returnTo=` loops and arbitrary params):
     - `/review/<id>` (single `[A-Za-z0-9][A-Za-z0-9_-]*` segment): **no** query keys
     - `/bank-accounts`: **no** query keys
     - `/transactions`: query keys subset of `{ accountId, dateFrom, dateTo, categoryId, projectId, page }` (single value each, no `returnTo`)
     - `/tax-close/<id>`: query keys subset of `{ periodId }` (single value, no `returnTo`)
4. **In-place links & failure/cancellation honesty (M1, M4):**
   - `ReviewCoverageCard`: account row → `/transactions?accountId=<enc>&dateFrom=<periodStart>&dateTo=<periodEnd>&returnTo=/review/<encReviewId>`; `"Add files"` / `"Upload a statement"` (active accounts only) → `/upload?reviewId=<encReviewId>&accountId=<encAccountId>`; single-close mismatch → `/tax-close/<encCloseId>?periodId=<encPeriodId>&returnTo=/review/<encReviewId>`.
   - `BankAccountsClient`: keep account-name link to `/transactions?accountId=<enc>`; add `"This month"` / `"Last month"` links with explicit `dateFrom`/`dateTo` + `returnTo=/bank-accounts`, and `"Upload file"` → `/upload?accountId=<enc>` for active accounts only.
   - Returning via `returnTo` calls `router.refresh()`. If refresh fails or an upload/reconcile action is cancelled, clear or visually banner stale state (`"Could not refresh — figures may be out of date"` / `"Action cancelled — no changes saved"`) rather than showing prior account figures or implying success (PRD lines 65, 81, A5).

### D3 · Read-only reconciliation preview in Tax Close period detail (M3 with-close, A2, A3, A6)
1. **Harden `GET /api/finance/tax-close/[closeId]/periods/[periodId]` (`route.ts`):** Validate `detail.closeId === params.closeId`; mismatch returns `404 Record not found.`.
2. **Add pure computed `preview` to `StatementPeriodDetail` (`src/lib/tax-close/service.ts:1125-1195`):**
   - Invoke pure `reconcilePeriod(...)` in memory during `getStatementPeriodDetail` — **zero DB writes**.
   - Reuse the exact empty-statement sentinel (`service.ts:134-135`: `!period.sourceEvidence?.trim() && lines.length === 0 && statementActivity.equals(0) && openingBalance.equals(0) && closingBalance.equals(0)` → `statement: null`, `status: 'unverified'`, `reasons: ['missing_statement']`).
   - Preserve `OWNER_ATTESTED` periods: expose `basis: 'owner_attested' | 'bank_comparison' | 'missing_statement'`; when attested, never relabel as `'reconciled'` / `"Bank-reconciled"` (PRD line 76, A4). Use the service-local lowercase `StatementPeriodStatus` union (`service.ts:34, 45-51`) for `storedStatus`.
   - Recompute `statementActivityCents` live from `lines` (never trust stored `statementActivityCents`, which `upsertStatementPeriod` sets to `0.00` on create and leaves stale on update/ledger edits).
   - Expose derived `unexplainedLedgerEntryIds`: `result.unmatchedLedgerEntryIds` minus every non-null `item.explainsLedgerEntryId` in `result.timingItems` (eliminates the `reconcile.ts:146` double-report so documented timing items explain their entry once, PRD A3).
   - Expose `asOf: new Date().toISOString()` and `staleAgainstStoredStatus: boolean` (`storedStatus !== 'owner_attested' && storedStatus !== livePreview.status`) so post-reconcile ledger edits visibly prompt a recheck (PRD line 68).
3. **Read-only UI panel & URL preselection (`/tax-close/[closeId]?periodId=<id>&returnTo=...`):**
   - Accept `searchParams` (`periodId`, `returnTo`) in `src/app/tax-close/[closeId]/page.tsx`; validate `periodId` belongs to `status.periods` (invalid/foreign renders a visible alert, never silently selects another period, PRD A6).
   - Render a new **read-only** `PeriodReconciliationSummary` component (never reuse mutating `PeriodEditor`, whose Save path clears attestations) showing: internal balance failure (`balance_mismatch`) separated from ledger mismatch; Statement activity vs. Ledger activity + unexplained difference (showing unmatched lines even when net difference is `0`, PRD A3); Statement-only lines, Unexplained ledger-only entries, Documented timing items (once each), and Matched pairs. `"Edit statement"` / `"Run verification"` stay separate confirmed actions.
4. **MCP contract updates (`output-schemas.ts` & catalog baseline):** Extend `periodDetail` in `src/lib/mcp/output-schemas.ts:477-489` with the optional `preview` object (preventing plain `z.object` from stripping it from `structuredContent`), update `src/lib/mcp/__fixtures__/finance-catalog-baseline.json`, `finance-catalog-contract.test.ts`, `tax-close-data.test.ts`, and `docs/finance-mcp.md`.

### D4 · Exact receipt navigation (M5, A1, A5, A6)
1. **`GET /api/receipts` (`src/app/api/receipts/route.ts`):** Add optional `transactionId` and `receiptId` query params scoped strictly by `userId`. When `transactionId` is supplied, verify `prisma.transaction.findFirst({ where: { id: transactionId, account: { userId } } })`; missing/foreign returns `404` (never falls back to unfiltered receipts, PRD A6).
2. **`/receipts` SSR & client (`src/app/receipts/page.tsx`, `receipts-page-client.tsx`):** Accept `transactionId`, `receiptId`, and `returnTo` (validated via `safeReturnTo`). Validate ownership on SSR; invalid/foreign links render a `FilterAlert`. Auto-expand exact `initialReceiptId` when 1 receipt; scope strictly to `initialTransactionId`’s receipts when N receipts; render `"Back"` to `returnTo` and explicit caption `"Attached receipt — receipts support a charge and do not establish bank reconciliation."` (PRD line 66).
3. **`TransactionRow` (`src/components/transactions/rows/transaction-row.tsx:182-196`):**
   - `0` receipts: visible/accessible `"No receipt linked"` (never `"Missing required evidence"`).
   - `1` receipt: keyboard-focusable link to `/receipts?receiptId=<id>&transactionId=<row.id>&returnTo=<encCurrentTransactionsUrl>` (`"1 receipt attached"`).
   - `N > 1` receipts: link to `/receipts?transactionId=<row.id>&returnTo=<encCurrentTransactionsUrl>` (`"N receipts attached"`).

---

## 6. Explicitly deferred work & entry gates (Increment 1 snapshot)

The CSV path now uses separate source evidence, never synthetic Tax Close lines. The walkthrough was waived; a dedicated screen still needs demonstrated benefit. R1, R2a and H2a have follow-on contracts above. Use the Port for all feed gates.

| Work item | Why it waits | Entry gate or governing follow-on (no approval implied) |
|---|---|---|
| **Dedicated account-month screen** | In-place Slice D covers M1, M2, M4, M5 and with-close M3. | Demonstrate a material gap in the in-place flow. PRD §9 is a possible measurement method. |
| **Upload-only M3 (no Tax Close)** | Originally deferred for lack of source evidence. | [Increment 2](sdd-bank-to-books-increment-2.md) now covers eligible captured CSVs without creating `StatementLine` rows. |
| **I1–I2 · Feed identity** | Exact file hashes cannot prove relinks. | Port §§3–5: scoped identities, conflicts, currency, per-row decisions, receipts and disposable replay tests. Pass before live import. |
| **B1–B2 · SimpleFIN + Enable Banking** | Hosted access requires independent security and permission checks. | Follow Port §4. Require approved custody and erasure, verified grants, replay, isolation and recovery. Verify live coverage separately per approved bank. |
| **R1–R3 (Saved views, Transfers, Rules)** | Bundling conflates three unrelated surfaces and hides `MovementMatch` cross-close hazards + `rawDescription` migration. | Ship separately: R1a same-line split `categoryId + projectId` filter + line-level currency totals (€30/€70 split check, line 141); R2a harden `applyMovementMatch` guards + exclude split legs from proposer (do not widen outside `TaxClose` without unifying FS `load.ts:505` + unique legs); R3a decide `REVIEW_RULES_ENABLED` + port MCP `"18 match / 12 win / 6 covered"` simulation to `/rules` (line 143). |
| **H1–H2 (Drill-down & Versioned workbook)** | Independent of C1–C3 and M; H2 requires new snapshot storage + solving parent `receiptCount` attribution on splits. | Small follow-on PRs after Increment 1: H1 classified-line drill-down + `(legacy)` suffix; H2a fix split `receiptCount` double-count & business-only personal-data boundary (line 153) before H2b immutable versioned `FinanceExportSnapshot` (line 156). |
| **S1–S2 (Bill instalments / Net invoice fees)** | M–L migrations touching cash-row exclusivity or 7 SQL KPI CTEs + FS non-cash items; no frequency evidence exists. | Pilot evidence demonstrating which single settlement gap occurs more often and costs more errors. |

---

## 7. Verification, release order, and rollback

### PRD ID → Verification mapping

| PRD IDs | Automated test suites (new & updated) | Pass condition |
|---|---|---|
| **C1** | New `src/lib/receipt-matching.test.ts` + updated `src/lib/inbound-receipts/service.postgres.ts` | €63 expense receipt excludes +€63 credit, £63 debit, missing currency, raw currency symbol (`"€"`/`"$"`), missing/rollover date (`2026-02-30`), `NaN`/`true`/`<=0` totals, `PROCESSING`/`INVOICED` status; handles string `"63,00"` via `parseAmount`; two €63 debits (incl. 1 existing + 1 newly imported), two €63 receipts (incl. 2 attachments in one inbound email), or bipartite chain `r1–t1–r2–t2` link **zero**; unique pair links once; two concurrent connections racing different receipts onto the **same** transaction link at most one; concurrent manual link wins; historical links untouched. |
| **C2** | New `src/lib/transactions/delete-transactions.test.ts`, `src/app/api/transactions/bulk-delete/route.postgres.ts`, `src/components/transactions/hooks/use-bulk-select.test.ts` | Select 3 entries, link middle to a Bill (and separately test active InvoicePayment, Deposit, PeriodLock, MovementMatch, active AllocationSet, StatementLine, TimingItem, FixedAssetSource, EscrowEntry via split, active MaintenanceRequest, pending PropertyChangeIntent) after confirmation opens → `409 BULK_DELETE_BLOCKED`, **0 deleted**, blocker named, selection preserved; voided `InvoicePayment` unlinks cleanly and deletes; second-tab split/receipt attach triggers `409 CONFIRMATION_STALE` with fresh counts; clean delete → exact `deletedCount`; network drop/5xx → no false success, no blind retry, selection preserved, refresh reconciles; single `DELETE /api/transactions/[id]` parity verified. |
| **C3** | Updated `src/lib/financial-statements/classify.test.ts`, `readiness.test.ts`, `balance-sheet.test.ts`, `preview.test.ts`, `render.test.ts`, `service.postgres.ts` | −€110 paired with +€100 → €100 excluded each side, −€10 `UNCLASSIFIED` (`PARTIAL_MOVEMENT_REMAINDER`), purchase counted once; second opposite +€10 remainder leaves **both** visible and readiness blocked (`count === 2`, `absCents === 2000`) + comparative P&L prior-year visibility; allocated row where `excluded` covers `matchedCents` preserves its `expense` portion; conflicting allocation fails closed (`CONFLICTING_MOVEMENT_ALLOCATION`); one-leg-in-scope asymmetry pinned; `balance-sheet.ts` signed identity holds; `matchedCents` edit changes fingerprint; previously issued snapshot payload renders byte-identically. |
| **M2, A4** | Updated `src/lib/domain/observed-coverage.test.ts`, `observed-coverage.postgres.ts`, `monitor-coverage-summary.test.ts`, `review-schemas.test.ts`, `src/lib/mcp/finance-catalog-contract.test.ts`, `src/components/review/__tests__/review-workspace.browser.test.tsx` | Strict precedence (`MISMATCHED > RECONCILED > OWNER_ATTESTED`) order-independent; attested-only month never claims `"Bank-reconciled"`; flag-off emits `evidenceBasisUnavailable: true` (no zero counts, no upload prompt); partial header shows declared dates; overlapping closes (even same-status) render chooser and never combine totals; archived account blocks upload and explains restore; new optional fields survive `ReviewDetailSchema` `.strip()`, `reviewReadSnapshot`, `reviewCoverageRow`, and strict `statusCoverageRow`. |
| **M1, M4, A1, A5, A6** | Updated `src/app/api/transactions/route.test.ts`, new `src/lib/transactions/query.test.ts`, `src/lib/safe-return-to.test.ts`, `bank-accounts-client.browser.test.tsx` | 201 entries (incl. 1 split, 2 genuine identical purchases, month-end entry) → SSR & API counts match, full-month signed parent total identical on page 1 and page 2, split counted once, parent total hidden with explanation when `projectId`/`categoryId` filter is active, invalid/`dateFrom > dateTo` rejected cleanly, lookalike accounts show distinguishing ref, `safeReturnTo` rejects `//`, `/\`, `%2e%2e`, `javascript:`, hashes, and nested `returnTo=`, invalid/foreign `accountId` never broadens scope, second-tab period-lock or archive fails disallowed mutations safely, interrupted refresh / cancelled action visibly reported without stale figures. |
| **M3, A2 (narrowed: Tax Close period), A3, A6** | Updated `src/lib/tax-close/service.test.ts`, `src/lib/mcp/tax-close-data.test.ts`, `src/lib/mcp/finance-catalog-contract.test.ts`, new `src/app/api/finance/tax-close/[closeId]/periods/[periodId]/route.test.ts` | Pure GET returns computed `preview` with zero DB writes and survives MCP `periodDetail` output schema; **A2 (with-close):** pre-seeded €50 mismatch period + overlapping CSV import via existing `dedup.ts` adds only −€50, return + preview updates activity to +€150, repeating complete file adds 0 rows; **A3:** false-zero (+€500/−€200 vs. +€800/−€500) reports net 0 **and** unmatched lines (never pass), timing-explained entry appears once; `balance_mismatch` distinct from ledger mismatch; empty-statement sentinel & `OWNER_ATTESTED` preserved; mismatched `closeId`/`periodId` or foreign user returns `404`. |
| **M5, A1, A5, A6** | Updated `src/app/api/receipts/route.test.ts`, `src/components/transactions/rows/transaction-row.test.ts`, new `src/components/receipts/receipts-page-client.browser.test.tsx` | 0 receipts → `"No receipt linked"`; 1 receipt → opens exact receipt with non-reconciliation caption; N receipts → scopes strictly to that transaction’s receipts; `returnTo` restores exact account+month; foreign `transactionId`/`receiptId` returns `404` / alert, never unfiltered list. |

### Release order (independent, zero-migration)
Every slice runs `pnpm lint`, `pnpm test`, relevant `pnpm test:*-postgres`, `pnpm validate:sql`, `pnpm run build:capabilities --check`, `node scripts/check-project-naming.mjs`, and `pnpm build` before deploy:
1. **Release 1 (Slice A — C1):** Deploy unified receipt matcher (`receipt-matching.ts` + `inbound-receipts/service.ts`). Zero schema/UI risk; unblocks trustworthy receipt copy.
2. **Release 2 (Slice B — C2):** Deploy `POST /api/transactions/bulk-delete` + shared `deleteOwnedTransactions` + confirmation dialog/hook rework together.
3. **Release 3 (Slice C — C3):** Deploy Financial Statements partial-transfer remainder + non-offsettable `'UNCLASSIFIED'` readiness + comparative visibility + fingerprint update. Note live preview hash change for sets with movement matches in release notes; verify existing issued snapshot exports are byte-identical.
4. **Release 4 (Slice D — Narrowed M1–M5):** Deploy D1 (`sdd-canonical-evidence-status.md` + flag-off honesty + overlapping-close chooser + schema/catalog updates), D2 (shared `buildTransactionWhere` + SSR dates + parent-basis totals + `safeReturnTo` + links), D3 (read-only period preview + `closeId` validation + MCP `periodDetail` schema), and D4 (exact `/receipts` navigation) — together or as D1→D2→D3→D4 sub-PRs. Keep production coverage enabled. Verify all three everyday import outcomes in §1 before release.
5. **After Release 4:** Walkthrough waived by the owner; no measured savings. Increment 2 owns CSV checks; the Port owns feed I1–I2 and its own migration and rollback plan. The dedicated screen stays deferred.

### Rollback
All four slices are zero-migration and independently revertible as code-only units:
- **Slice A:** Revert matcher commit; historical links are unaffected.
- **Slice B:** Revert bulk-delete route + client hook together (do not leave client calling a removed route).
- **Slice C:** Revert FS load/classify/readiness/fingerprint commit; issued snapshots remain intact and byte-identical.
- **Slice D:** Revert any sub-PR independently (including its paired MCP catalog baseline fixture); additive `statementEvidence` and `preview` fields are optional for existing readers/MCP clients, and code rollback retains the existing production coverage setting. Disabling coverage is a separate configuration decision.

## 8. Rules backlog

**30 December 2026 · Design only, outside Increment 1.** [PRD acceptance scenarios](prd-bank-to-books.md#rules-backlog). Both extensions reuse the [saved-rule evaluation and confirmation contract](../specs/sdd-mcp-saved-rules.md#shared-evaluation-and-app-behavior). Neither depends on a bank feed, a new merchant entity or a copy of the original Description.

### R4 · Rules Health

Add a read-only view under `/rules`. Resolve the authenticated owner and validate the selected accounts and dates server-side. Reuse the scoped simulation bounds: 1–50 owned accounts, at most 366 UTC days and 2,000 candidate transactions before filtering. Ask for a narrower scope on overflow. Distinguish an empty scope, an unavailable evaluation and a completed evaluation with no findings.

1. Load active rules in ascending priority then ID order and read the scoped parent transactions once. Use `importFact` and the existing matcher. Collect all matches for diagnosis; only the first supplies actions. Never inject a ledger Payee or tags into import facts. Label the result **if imported today**; it cannot establish which rule ran historically.
2. Count distinct transactions for the overall overlap total, even when three rules match. Per rule report matches, wins and matches lost to earlier winners. Group losses by winning rule with name, priority and differing actions. Compare complete actions, including category, Payee, assignment, notes and tags. Show changed field names without exposing notes or unowned targets.
3. Flag possible redundancy only for identical nonempty match sets and equivalent actions in scope. Separate zero matches from zero wins. Explain unavailable import fields where they prevent matching; an OR condition can still match via Description. Flag a broad text match for inspection when its examples span distinct owned Payees. These are leads, not proof of error.
4. For missing automation, compare the winning Payee with the stored owned Payee **after** evaluation. Group repeated occurrences on distinct entries by Payee, separating an absent assignment from a conflicting one. Show counts and up to 20 permitted examples per opened finding. Use stable ordering and disclose truncation. Never present overlapping finding counts as additive.
5. Link to a scoped preview for one proposed change at a time. For pause, reveal fallback winners and lost actions; for a new rule, show displacement as well as earlier winners. Require fresh confirmation of the exact change through the saved-rule service. No automatic cleanup or historical apply.

### R5 · Payee rules in Monthly Review

Extend the [existing opt-in Review offer](../specs/prd-monthly-review.md) rather than adding a second prompt. Respect Review availability, owner checks and receipt eligibility. Share the Transactions variant inputs and impact display. Keep Review’s server-side receipt checks; the standalone Transactions endpoint cannot establish which entries were excluded.

- After a successful one-time action, let the owner explicitly select one owned Payee and 1–10 trimmed, case-insensitively distinct Description fragments (up to 200 characters each, joined by OR). Retain Review’s keyword specificity checks. Do not infer a Payee from mixed merchants. Preserve the category and any optional or required project action from the receipt; do not silently replace them with Payee-only actions.
- Recompute the full selected and excluded sets from the owned receipt and Review scope. Show predicate matches, wins, displaced actions and excluded matches separately. Require acknowledgment of exclusions or narrower variants. Check equivalence across the full definition, including Payee and project. The month and exclusions limit inspection, not future applicability.
- Bind the receipt, selection, exclusions, acknowledgment, variants, resolved targets, priority, competing actions and underlying facts to the reviewed version. Edits invalidate it. Revalidate on save, reuse the receipt’s retry identity and return the original result on exact replay. A stale preview requires refresh. Decline, failure or reload must preserve the one-time change and allow recovery in Review.

### Verification before delivery

Use synthetic cases: three matching rules count as one overlap; equal priority without shared matches produces none; same category with different projects is not redundant; a Payee-only condition cannot match a new import. Verify scope limits, tenant denial, masked foreign targets and zero writes on inspection. Exercise Review with rules off, mixed merchants, a required project, excluded matches, changed priority, cancel, reload and lost-response retry. Confirm one saved rule, no repeated receipt action and zero historical edits from saving. Check that both variants match a later import outside the sample dates without changing Description.
