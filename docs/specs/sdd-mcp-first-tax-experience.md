# SDD: MCP-First Tax Experience & Close Completion

**Status:** Implemented (Phases A–C shipped 2026-12-12; TY2025 real-data completion waived by owner decision) · rev. 1, 2026-12-11 · **Companion:** [PRD](./prd-mcp-first-tax-experience.md) (`MX-`) · **Repo:** `~/backoffice-ai` · **Constraint:** Single-owner (`userId`-scoped), additive-only DDL, pure integer-cent cores, `Decimal` at core / `toDisplay()` at edge, TINs app-only, no live bank feeds

This document specifies the root causes in the current codebase, additive schema changes, pure computation modules, service functions, MCP tool contracts, security/period-lock invariants, and verification plan for `MX-R1.1` through `MX-R4.3`. It extends existing `tax-close`, `tax-1099`, `tax-warnings`, `finance-report`, and `ledger-change-sets` modules rather than creating parallel machinery.

---

## 1. Verified Codebase Root Causes (Audited 2026-12-11)

| PRD Req | Current file & line | Verified behavior | Fix in this SDD |
|---|---|---|---|
| `MX-R1.1` | `src/lib/tax-close/service.ts:407` | Only `createTaxClose` and `deleteTaxClose` exist; `filingOwner` and `accountIds` are immutable post-create. | Add `updateTaxClose()` with `expectedUpdatedAt` CAS, safe period add/prune, and optional `propertyOwners` map (§3.1). |
| `MX-R1.2` | `src/lib/mcp/tax1099-data.ts:25–107` | Exposes `list_vendors`, `get_vendor`, `link_payee_to_vendor`, `update_vendor_tax_profile`; no `create_vendor`. | Add `createVendorTaxProfile()` + `create_vendor` MCP tool with optional atomic `linkPayeeId` and zero TIN fields (§3.2). |
| `MX-R1.3` | `src/lib/mcp/finance-tools.ts:442–458`, `src/lib/finance/ledger-change-sets/config.ts:3–10` | C2 tools (`propose_property_attribution`, `propose_transaction_change_set`, `resolve_transaction_change_set`) are gated on `changeSetOrigin()`, which requires `MCP_FINANCE_CHANGE_SETS_ENABLED=1` plus a valid `MCP_RESOURCE_URL` (origin derived from it) — the flag is unset in prod while `CLOSE_VELOCITY_ENABLED=1` exposes `suggest_property_attribution`. Change sets cap at 25 rows (`MAX_ROWS` in `policy.ts:7`) with no rule-to-proposal path. | Enable `MCP_FINANCE_CHANGE_SETS_ENABLED=1` in prod (subject to `docs/c2-release-review.md` gates); raise `MAX_ROWS` to 200; add `propose_categorization_rule_change_set` reusing `LedgerChangeSet` (`payloadVersion: 3`) (§3.3). |
| `MX-R1.4a` | `src/lib/mcp/finance-report.ts:229–231` | `isCategorizedTransfer()` checks only `category.label.trim().toLowerCase() === 'account transfer'`, leaving 176 `Credit card payment` rows (`$73,990.49` / `$75,515.43`) inside `excludingCategorizedTransfers`. | Add `isTransferOrSettlement()` predicate and additive `excludingTransfersAndSettlements` rollup on `CurrencyRollup` + XLSX summary tab (§3.4). |
| `MX-R1.4b` | `src/lib/tax-close/service.ts:734–750` | `proposeCloseMovements()` scans all in-scope transactions without excluding legs already stored in `MovementMatch`, contradicting `preview_tax_close.movementReview.proposedCount`. | Load existing `MovementMatch` leg IDs for `closeId` and exclude them by default (`includeMatched = false`) (§3.4). |
| `MX-R1.4c` | `src/app/api/transactions/import/route.ts:162` | `/api/transactions/import` is the **sole** commit funnel (the only `importBatch.create` site) and already sets `Account.lastImportAt` when `totalImported > 0` — but only since 2026-10-08 (`90e1c6c8`), so earlier batches left `lastImportAt` null. `/api/upload` and `/api/upload/pdf` are parse/preview only and never commit. | One-time SQL backfill from `MAX(ImportBatch.createdAt)` + regression test pinning the existing sync (§3.4). |
| `MX-R2.1` | `src/lib/mcp/tax-intake-data.ts:28–31` | Returns flat account counts with no activity tiering or close-scope recommendation. | Add pure `triageCloseScope()` + `triage_tax_close_scope` MCP tool (§3.5). |
| `MX-R2.2` | `prisma/schema.prisma:1676–1704` | `StatementPeriodStatus` has only `UNVERIFIED \| RECONCILED \| NEEDS_REVIEW \| MISMATCHED`; no MCP attestation write path. | Add `OWNER_ATTESTED` status + attestation metadata columns + `attest_statement_period` & `bulk_attest_zero_activity_periods` tools (§2.1, §3.5). |
| `MX-R2.3` | `src/lib/tax-close/report.ts:62,304` | `candidateTaxLines` derives only from accepted allocation sets, so categorized-but-unallocated rows yield `$0` confirmed lines with no indication of what bulk allocation would unlock. | Compute read-only `projectedSummary` via `loadBulkAllocation()` (`bulk-allocation-preview.ts:99`) / `deriveAllocationBatch()` (`bulk-allocate.ts:64`) and attach to `preview_tax_close` and `get_tax_close_workflow` (§3.6). |
| `MX-R3.1` | `src/lib/tax-warnings/registry.ts` | Emits one warning record per transaction (93 flat items on TY2025, 12 rows for `$0.47` interest). | Add pure `groupTaxWarnings()` with dollar-impact sort and materiality tiers (`HIGH \| MEDIUM \| DE_MINIMIS`), default `grouped: true` on MCP (§3.7). |
| `MX-R3.2` | `src/lib/mcp/tax-intake-policy.ts` | 11 dense multi-part CPA questions; returns 3 at a time; no clue-triggered multi-jurisdiction follow-up. | Simplify question copy to single-topic plain English, return 2 `nextQuestions`, add pure clue-triggered `suggestedFollowUps[]` (§3.8). |
| `MX-R3.3` | `src/lib/mcp/finance-report.ts:254`, `src/lib/tax-warnings/registry.ts:79` | Emits relative paths only (`downloadPath`, `deepLink`, `reviewPath`). | Add helper `resolveAppUrl(relativePath)` using `NEXT_PUBLIC_APP_URL`, falling back to the `MCP_RESOURCE_URL` origin, emitting optional `appUrl` alongside relative paths (§3.8). |
| `MX-R4.1` | `src/lib/tax-close/service.ts:672–685` | `listCloseTransactions(userId, closeId, limit = 500)` lacks `offset`, `totalCount`, and `id` tie-breaker. `summarizeTaxClose()` slices `unresolvedItems.slice(0, 100)`. | Add `offset`, `limit`, `allocationState`, `totalCount`, `nextOffset`, deterministic `orderBy: [{ date: 'desc' }, { id: 'desc' }]`, and `list_close_unresolved_items` (§3.9). |
| `MX-R4.2` | `src/lib/mcp/tax-intake-data.ts:14` | `const SAMPLE_LIMIT = 25` silently drops account #26 (`WF Credit X5078`). | Raise `SAMPLE_LIMIT` to `100` (§3.8). |
| `MX-R4.3` | `src/lib/mcp/finance-data.ts` | Payee CRUD has create/update/list only; duplicate payees cannot be consolidated. | Add `previewPayeeMerge()` / `applyPayeeMerge()` with `PeriodLock` guard and CAS (§3.9). |

---

## 2. Data Model (Additive DDL Only)

Phase A requires **zero DDL**. Phase B has one optional additive JSON column; Phase C adds `OWNER_ATTESTED`, attestation provenance fields, and one small receipt table for payee merges (§2.3). Per `CLAUDE.md`, `DIRECT_URL` is required for `pnpm db:push`, and prod DDL requires explicit owner approval per phase.

### 2.1 Phase B — Per-property filing owner defaults on `TaxClose`

```prisma
model TaxClose {
  // ... existing fields
  filingOwner    String?
  propertyOwners Json?    // optional Record<workspaceId, string> owner defaults for bulk allocation
  accountIds     String[]
  // ...
}
```

- `propertyOwners` stores `{ [workspaceId: string]: string }`, validated on write (every key must be an owned `Workspace.id`, values trimmed `1..200` chars).
- `previewBulkAllocation()` and `proposeBulkAllocation()` resolve each row's filing owner in precedence order: explicit call-time `ownerMap[workspaceId]` → `close.propertyOwners[workspaceId]` → `close.filingOwner`. This eliminates re-sending `ownerMap` on every batch.

### 2.2 Phase C — Owner-attested statement periods

```prisma
enum StatementPeriodStatus {
  UNVERIFIED
  RECONCILED
  OWNER_ATTESTED   // NEW: owner declared balances or zero activity (distinct from line-reconciled)
  NEEDS_REVIEW
  MISMATCHED
}

enum StatementAttestationKind {
  ZERO_ACTIVITY
  CLOSED_ACCOUNT
  BALANCE_DECLARED
}

model StatementPeriod {
  // ... existing fields
  status            StatementPeriodStatus     @default(UNVERIFIED)
  attestationKind   StatementAttestationKind? // non-null only when status == OWNER_ATTESTED
  attestationNote   String?                   // max 500 chars, owner-stated evidence description
  attestedAt        DateTime?
  attestedVia       String?                   // 'MCP' | 'APP'
  // ...
}
```

**Enum migration note (`CLAUDE.md`):** Adding a new Postgres enum value (`ALTER TYPE "StatementPeriodStatus" ADD VALUE IF NOT EXISTS 'OWNER_ATTESTED'`) is purely additive and non-destructive. Existing `RECONCILED`, `UNVERIFIED`, `NEEDS_REVIEW`, and `MISMATCHED` rows are untouched.

**Period-lock trigger (`docs/sql/period-lock-guard.sql`, verified):** `StatementPeriod` **is** covered — the trigger list at line 115 includes it and `backoffice_guard_dated_value` (line 65) evaluates the **last day** of `period`, so attesting (or deleting, see §3.1) a period ending on/before `PeriodLock.lockedThroughDate` is rejected by Postgres with `409 PERIOD_LOCKED` automatically. Still enforce `assertDatesUnlocked()` in `attestStatementPeriod()` first for a clean error shape.

### 2.3 Phase C — Payee merge receipt (audit + idempotency record)

```prisma
model PayeeMergeReceipt {
  id              String   @id @default(cuid())
  userId          String
  idempotencyKey  String
  previewHash     String
  targetPayeeId   String
  sourcePayeeIds  String[]
  mergedCount     Int      // transactions re-pointed
  createdAt       DateTime @default(now())

  @@unique([userId, idempotencyKey])
  @@index([userId])
}
```

- Written **in the same transaction** as the merge itself (§3.9B): the receipt is both the idempotency record (a retry with the same key returns the stored receipt; a retry with the same key but a different `previewHash` is `409`) and the audit trail of who merged what, when. There is no generic audit model in this schema to reuse, and `LedgerChangeSet`'s payload/CAS machinery (transaction-row fingerprints, browser review semantics) fits entity deletion poorly — hence a dedicated table.
- `userId` is a plain Clerk string with no FK (the schema-wide pattern), so receipts must be included in the owner-erasure sweep alongside `LedgerChangeSet.eraseOwner` handling; `targetPayeeId`/`sourcePayeeIds` are stored IDs captured at merge time and intentionally survive later payee deletion as history.

---

## 3. Detailed Module & Service Designs

### 3.1 `updateTaxClose` (`MX-R1.1`)

**Files:** `src/lib/tax-close/service.ts`, `src/lib/mcp/tax-close-data.ts`, `src/lib/mcp/output-schemas.ts`, `src/lib/mcp/finance-tools.ts`

```ts
export const updateTaxCloseSchema = z.strictObject({
  closeId: id,
  expectedUpdatedAt: z.iso.datetime().describe('updatedAt from list_tax_closes or last write; rejects stale writes.'),
  filingOwner: z.string().trim().min(1).max(200).nullable().optional(),
  propertyOwners: z.record(id, z.string().trim().min(1).max(200)).nullable().optional(),
  workspaceId: id.nullable().optional(),
  accountIds: z.array(id).min(1).max(100).optional(),
})
```

**Service algorithm (`prisma.$transaction`, `RepeatableRead`):**
1. Load `close = await requireClose(userId, closeId)`.
2. Reject if `close.updatedAt.toISOString() !== input.expectedUpdatedAt` (`409 STALE_CLOSE`).
3. Reject if `close.status` is neither `DRAFT` nor `NEEDS_REVIEW`, or if a non-draft (finalized) `CloseSnapshot` exists (`isDraft: false`) (`409 CLOSE_FINALIZED`).
4. If `accountIds` provided:
   - Deduplicate and verify all `accountIds` belong to `userId` (`404` otherwise).
   - Compute `added = newSet \ oldSet`, `removed = oldSet \ newSet`.
   - For `removed`: query `StatementPeriod` (`status != UNVERIFIED`), `AllocationSet` (`isActive: true`, `transaction.accountId in removed`), and `MovementMatch` (`fromTransaction.accountId in removed OR toTransaction.accountId in removed`). If any exist, **reject (`409 ACCOUNT_HAS_CLOSE_WORK`)** listing exact account names and counts (never silently delete work).
   - Delete `UNVERIFIED` `StatementPeriod` rows for `removed` accounts; seed 12 `UNVERIFIED` `StatementPeriod` rows (`YYYY-01`..`YYYY-12`) for `added` accounts.
5. If `workspaceId` provided and differs from `close.workspaceId`: reject (`409 WORKSPACE_IN_USE`, naming the count) while any active `AllocationSet` exists for the close — changing scope mid-allocation would strand sets whose lines fall outside the new scope (`OUT_OF_PROPERTY_SCOPE` only guards future derivations). Zero active sets → change is free.
6. If `propertyOwners` provided (non-null): verify all keys are owned `Workspace` IDs belonging to `userId`.
7. Update `TaxClose` with CAS `where: { id: closeId, userId, updatedAt: close.updatedAt }` and return updated `TaxCloseSummary` plus `{ addedAccountIds, removedAccountIds, seededPeriods, removedPeriods }`.

---

### 3.2 `createVendor` (`MX-R1.2`)

**Files:** `src/lib/tax-1099/service.ts`, `src/lib/mcp/tax1099-data.ts`, `src/lib/mcp/output-schemas.ts`, `src/lib/mcp/finance-tools.ts`

```ts
export const createVendorSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  taxClassification: z.enum(TAX_CLASSIFICATION_VALUES).default('UNKNOWN'),
  isAttorney: z.boolean().default(false),
  is1099Trackable: z.boolean().default(true),
  mailingAddress: z.string().trim().max(500).nullable().optional(),
  specialty: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  linkPayeeId: id.optional().describe('Optional owned payee ID to link atomically to the new vendor.'),
  allowDuplicateName: z.boolean().default(false),
})
```

**Invariants:**
- Deliberately **no `taxId` or `taxIdCipher` parameter** (strict Zod object rejects unknown keys).
- Duplicate check: `prisma.vendor.findFirst({ where: { userId, name: { equals: input.name, mode: 'insensitive' } } })`. If found and `!allowDuplicateName`, throw `409 DUPLICATE_VENDOR_NAME` returning the existing `vendorId` so the agent can offer `link_payee_to_vendor` instead of creating duplicates.
- If `linkPayeeId` is supplied, run inside `prisma.$transaction`: verify payee ownership (`where: { id: linkPayeeId, userId }`), reject (`409`) if already linked to a *different* vendor, create `Vendor`, and update `Payee.vendorId`.
- Returns `{ id, name, taxClassification, isAttorney, is1099Trackable, mailingAddress, tinStatus: 'MISSING', linkedPayeeId }`.
- Registered behind existing `tax1099Enabled()` (`TAX_1099_ENABLED=1`) with `finance:write`.

---

### 3.3 Bulk Cleanup Parity: C2 Activation + Rule-to-Change-Set (`MX-R1.3`)

**Files:** `src/lib/finance/ledger-change-sets/policy.ts`, `src/lib/finance/ledger-change-sets/service.ts`, `src/lib/mcp/finance-rule-preview.ts`, `src/lib/mcp/finance-tools.ts`

1. **Deployment config fix:** Set `MCP_FINANCE_CHANGE_SETS_ENABLED=1` on Fly.io after owner approval (`changeSetOrigin()` in `ledger-change-sets/config.ts:3–10` also requires a valid `MCP_RESOURCE_URL`, already mandatory for the MCP endpoint; there is no `MCP_CHANGE_SET_ORIGIN` variable). Gate activation on the C2 release checklist in `docs/c2-release-review.md` (retention/erasure setup verified, designated test-account pass), not the flag alone. This exposes the already-tested `propose_property_attribution`, `propose_transaction_change_set`, `get_transaction_change_set_review`, and `resolve_transaction_change_set`.
2. **Raise row cap:** Raise `MAX_ROWS` in `src/lib/finance/ledger-change-sets/policy.ts:7` from `25` → `200` (matching `MAX_ATTRIBUTION_ROWS` and the bulk-allocation batch cap in `allocation-batches.ts:15`). `proposalInput` and `payloadSchema` derive their maxima from `MAX_ROWS`, so the saved-payload reader accepts raised v1 payloads unchanged; the 256 KB `MAX_PAYLOAD_BYTES` guard still applies at store time.
3. **Add `propose_categorization_rule_change_set`:**
   - **Input:** Same scope + `conditions` as `preview_categorization_rule` (`rulePreviewSchema`, `finance-rule-preview.ts:28`), plus `targetCategoryId: id`, `requestId: uuid`. Split rows are always excluded (forced): `resolveRows` hard-rejects any split transaction with `409 HAS_SPLITS`, so they must be filtered before snapshot and reported as exceptions.
   - **Execution:** Reuses `transactionFilter`/`resolveLedgerCategory` (`finance-data.ts`) and `matchesConditions` (`lib/rules/evaluate-condition`) — the same predicate `previewCategorizationRule` uses — inside a `RepeatableRead` transaction, filters out locked-period rows (via `PeriodLock`), split rows, and rows already in `targetCategoryId`, caps eligible targets at 200 in deterministic order (returning `truncated: true` + `remainingCount` if >200 so the owner can run sequential batches cleanly), computes per-row fingerprints, and persists a standard `LedgerChangeSet` (`payloadVersion: 3`, `kind: 'RULE_CATEGORIZATION'`) with 30-min expiry and `reviewVersion`.
   - **Payload plumbing (required, not free):** `policy.ts` currently branches only on versions 1 and 2 (`VERSION`, `ATTRIBUTION_VERSION`) in `readPayload`/`sealPayload`/`payloadEntries`, and `service.ts` branches in `verifiedRows`/`review`. Version 3 needs a `RULE_VERSION` constant, its own payload schema, and explicit branches in all four functions (defaulting to the attribution branch would silently misread v3 payloads). Fingerprints reuse the v1 `fingerprint()` (no `sourceRole`).
   - **Resolution:** Uses the **existing** `get_transaction_change_set_review` and `resolve_transaction_change_set` (browser review or MCP direct approval when `MCP_DIRECT_APPROVAL_ENABLED=1`), once the v3 branches above exist. No new resolution machinery beyond those branches.

---

### 3.4 Export Rollup Fix, Movement Filter & `lastImportAt` Sync (`MX-R1.4`)

#### A. Accountant export (`src/lib/mcp/finance-report.ts`)
- Keep `isCategorizedTransfer()` intact for backward compatibility on `excludingCategorizedTransfers`.
- Add pure predicate `isTransferOrSettlement(category: ExportCategory): boolean`:
  ```ts
  const SETTLEMENT_LABELS = new Set([
    'account transfer',
    'credit card payment',
    'credit card payments',
    'card payment',
    'transfer',
  ])

  export function isTransferOrSettlement(category: ExportCategory): boolean {
    if (category.key === 'uncategorized') return false
    const label = category.label.trim().toLowerCase()
    return SETTLEMENT_LABELS.has(label)
  }
  ```
- Extend `CurrencyRollup` additively:
  ```ts
  export type CurrencyRollup = {
    currency: string
    all: MoneyRollup
    excludingCategorizedTransfers: MoneyRollup
    excludingTransfersAndSettlements: MoneyRollup
  }
  ```
- Plumbing that must land with it: compute the settlement flag per export row alongside `isTransferCategorized` (`finance-report.ts:318,331`), add the new rollup row to `summarySheet` (`finance-report.ts:446–449`), and add `excludingTransfersAndSettlements` to the `currencyTotal` output schema in `src/lib/mcp/output-schemas.ts:152` — otherwise MCP response validation drops the new field.
- Add `'CATEGORIZED_CARD_SETTLEMENT'` to `ExportExceptionCode`? **No** — keep `exceptions` clean so existing tests don't break; instead expose `excludedSettlementCount` or include the new rollup column on the `Summary, Coverage & Exceptions` XLSX tab and update `EXPORT_WARNINGS[1]` to state clearly:
  - `excludingCategorizedTransfers` excludes only `'Account transfer'` (legacy rollup).
  - `excludingTransfersAndSettlements` excludes both `'Account transfer'` and `'Credit card payment'` rows (not bank-matched; use Tax Close for matched movement verification).

#### B. Movement proposal filter (`src/lib/tax-close/service.ts:734`)
- Extend signature: `proposeCloseMovements(userId: string, closeId: string, windowDays = 5, options?: { includeMatched?: boolean })`.
- Query `prisma.movementMatch.findMany({ where: { closeId, userId }, select: { fromTransactionId: true, toTransactionId: true } })`.
- When `!options?.includeMatched` (default): exclude all `fromTransactionId` and `toTransactionId` from `legs` before calling `proposeMovementMatches(legs, { windowDays })`, and return `{ matches, unmatchedTransactionIds, alreadyMatchedPairCount }`.
- Update `proposeCloseMovementsSchema` in `src/lib/mcp/tax-close-data.ts` with optional `includeMatched?: boolean`.
- Result: `propose_close_movements` and `preview_tax_close.movementReview.proposedCount` now agree 100%.

#### C. `Account.lastImportAt` backfill (forward sync already exists)
- Verified: `/api/transactions/import` is the only `importBatch.create` site (grep over `src/`) and already touches `Account.lastImportAt` when `totalImported > 0` (`route.ts:161–163`, added 2026-10-08 in `90e1c6c8`). `/api/upload/route.ts` and `/api/upload/pdf/route.ts` only parse/preview — they never commit rows — and bank-import sessions capture a CSV artifact that the owner then imports through the same funnel. No forward-sync code change is needed; add a regression test asserting `lastImportAt` advances on a successful import commit. **Observed discrepancy (re-verified live 2026-12-11):** all 26 GMAS accounts have `lastImportAt = null` despite 101 `ImportBatch` rows — so the audited imports either predate deployment of `90e1c6c8` or entered via a non-route path (seed/worker script). The backfill below is mechanism-agnostic and covers both; the regression test pins the route path going forward.
- One-time idempotent backfill SQL (run once with owner approval) for batches imported before 2026-10-08:
  ```sql
  UPDATE "Account" a
  SET "lastImportAt" = b.latest
  FROM (
    SELECT "accountId", MAX("createdAt") AS latest
    FROM "ImportBatch"
    GROUP BY "accountId"
  ) b
  WHERE a.id = b."accountId"
    AND (a."lastImportAt" IS NULL OR a."lastImportAt" < b.latest);
  ```

---

### 3.5 Scope Triage & Statement Period Attestation (`MX-R2.1`, `MX-R2.2`)

#### A. Pure scope triage (`src/lib/tax-close/scope-triage.ts` — NEW)
- `triageTaxCloseScope(userId, taxYear)` queries owned accounts with `taxYear` row count, `MIN(date)`, `MAX(date)`, `SUM(inflow)`, `SUM(outflow)`, and owned workspaces with `accountingRole` and `taxYear` row count.
- Pure classifier partitions accounts into:
  - `active`: `rowCount >= 5`
  - `lowActivity`: `1 <= rowCount <= 4` (includes `sampleDates`, `totalInflowCents`, `totalOutflowCents`, and heuristic clue `looksLikeSequentialFixture` when ≥3 accounts share a 4-digit suffix sequence with 1 row each — labelled strictly as a *clue*, never auto-excluded)
  - `zeroActivity`: `rowCount === 0`
- Also returns `recommendedAccountIds` (= `active` account IDs), `existingCloses` for that year (noting if an existing close includes zero/low-activity accounts and how many periods could be pruned), and `workspaceClues` (e.g., `UNATTRIBUTED` projects with >0 rows, active projects whose name matches `/^test\b|\(to-delete\)/i`).
- Exposed as read-only MCP tool `triage_tax_close_scope({ taxYear })`.

#### B. Statement period attestation (`src/lib/tax-close/service.ts` + `src/lib/mcp/tax-close-data.ts`)
- Two new write tools (`finance:write`, behind `MCP_TAX_CLOSE_ENABLED=1` + Phase C flag `MCP_STATEMENT_ATTESTATION_ENABLED=1`):
  1. `attest_statement_period`:
     ```ts
     z.strictObject({
       periodId: id,
       kind: z.enum(['ZERO_ACTIVITY', 'CLOSED_ACCOUNT', 'BALANCE_DECLARED']),
       openingBalanceCents: z.number().int().optional(), // required when kind === 'BALANCE_DECLARED'
       closingBalanceCents: z.number().int().optional(), // required when kind === 'BALANCE_DECLARED'
       note: z.string().trim().min(3).max(500).describe('Owner-stated source, e.g. "Confirmed from Dec 2025 BOA PDF statement" or "Account closed in 2024".'),
     })
     ```
     - **Pure validation rules:**
       - `ZERO_ACTIVITY` / `CLOSED_ACCOUNT`: **refuses (`409`)** if the period has any in-scope ledger transactions (`ledgerEntries.length > 0`)! Only genuinely empty periods can be zero-activity attested.
       - `BALANCE_DECLARED`: computes `ledgerNetCents = Σ(ledgerEntries.amountCents)`. Computes `expectedClosing = openingBalanceCents + ledgerNetCents`.
         - If `expectedClosing === closingBalanceCents`: sets `status = 'OWNER_ATTESTED'`, `openingBalance`, `closingBalance`, `statementActivity = ledgerNetCents`, `attestationKind = 'BALANCE_DECLARED'`, `attestationNote = note`, `attestedAt = now`, `attestedVia = 'MCP'`.
         - If `expectedClosing !== closingBalanceCents`: sets `status = 'MISMATCHED'` and returns `{ status: 'mismatched', differenceCents: closingBalanceCents - expectedClosing, ledgerNetCents }` — **never silently passes a balance break**.
       - Never overwrites a `RECONCILED` period (`409 ALREADY_RECONCILED`).
       - Enforces `PeriodLock` on the last day of `period`.
  2. `bulk_attest_zero_activity_periods`:
     ```ts
     z.strictObject({
       closeId: id,
       accountIds: z.array(id).min(1).max(50),
       kind: z.enum(['ZERO_ACTIVITY', 'CLOSED_ACCOUNT']),
       note: z.string().trim().min(3).max(500),
     })
     ```
     - Finds all `UNVERIFIED` periods in `closeId` for `accountIds` that have **0 ledger rows** in that month, marks them `OWNER_ATTESTED`, and returns `{ attestedCount, skippedWithActivityCount, skippedNonUnverifiedCount }`. Runs in one transaction.
- **Downstream status updates (`service.ts`, `report.ts`, `review-live.ts`, `tax-close-data.ts`):**
  - `service.ts` status maps are the first thing that breaks: `StatementPeriodStatus` (line 29), `STATUS_FROM_DB` (lines 38–43, typed over the DB enum — an unmapped `OWNER_ATTESTED` row becomes `undefined`), the `counts` initializer (line 162), and `getStatementPeriodDetail` (line 628) all need the new `'owner_attested'` value. `reconcile.ts` needs **no** new status: attestation bypasses `reconcilePeriod` rather than extending `ReconciliationStatus`.
  - `get_close_status.counts` adds `owner_attested: number` (additive).
  - `assessTaxClose` statement targets (`report.ts:103–109`, months where status `!== 'reconciled'`) and `deriveLiveReview` unreconciled count (`review-live.ts:47`) must treat `OWNER_ATTESTED` as covered but disclosed, or the 312-month wall and the handoff-stage pending count persist unchanged.
  - `get_tax_close_workflow.readiness` reports `unreconciledPeriods` (= `unverified + needs_review + mismatched`) and `ownerAttestedPeriods` separately so CPA disclosure is always explicit.
  - **Final-approval bypass (the load-bearing change):** `loadFinalReview` (`report.ts:368–377`) currently counts a period unready unless it is `RECONCILED` **with** `sourceEvidence` **and** re-derives `reconcilePeriod(...) === 'reconciled'` from stored statement lines — attested periods have no lines, so they re-derive as `mismatched`/`unverified` and block forever. Specify: an `OWNER_ATTESTED` period counts as ready iff `attestationKind`, `attestationNote`, and `attestedAt` are present and (for `BALANCE_DECLARED`) the stored opening/closing still tie to current ledger activity; such periods skip the `reconcilePeriod` re-derivation and the `sourceEvidence` requirement. Final app-only sign-off (`approveFinalTaxClose`, `report.ts:441`) permits them only when the owner explicitly passes `acknowledgeOwnerAttestedPeriods: true` in the attended browser form, and embeds exact `reconciledCount` vs `ownerAttestedCount` in the frozen `CloseSnapshot` payload. Draft freeze (`freezeTaxClose`) is unaffected — it already persists despite blockers.

---

### 3.6 Projected Candidate Summary (`MX-R2.3`)

**Files:** `src/lib/tax-close/report.ts`, `src/lib/tax-close/bulk-allocate.ts`, `src/lib/mcp/tax-close-data.ts`

In `assessTaxClose()` (`src/lib/tax-close/report.ts`), run **two** projections via `loadBulkAllocation(tx, userId, closeId, ownerMap)` (`bulk-allocation-preview.ts:99`, which wraps the pure `deriveAllocationBatch()` in `bulk-allocate.ts:64`) inside a dedicated `RepeatableRead` transaction — `loadReport`'s in-memory rows do not carry the `WarningRow` source shape derivation needs, and `loadBulkAllocation` itself is not gated on `closeVelocityEnabled` (only the MCP preview wrapper is):
1. With the close's real owners (`ownerMap` undefined; `close.filingOwner` / future `propertyOwners`): yields `readyToAllocateNowCount`.
2. With a synthetic sentinel owner `'__PROJECTED__'` supplied as every project's filing owner **and** as `filingOwner`: yields the `projected*` cent totals (the pass-1 projection is near-zero whenever `filingOwner` is null, since every income/expense row exceptions `MISSING_FILING_OWNER`), and `selected₂ − selected₁` is `unlockableWithFilingOwnerCount`. A single sentinel run cannot produce both counts.

Resulting **read-only** summary:

```ts
export type ProjectedCloseSummary = {
  confirmed: false
  disclaimer: 'Projected from current ledger categories; not confirmed allocations or filing figures.'
  projectedRentIncomeCents: number
  projectedExpenseCents: number
  projectedExcludedCents: number
  readyToAllocateNowCount: number
  unlockableWithFilingOwnerCount: number
  blockedByUnattributedProjectCount: number
  blockedByGuardrailCount: number
}
```

- Returned as an additive `projectedSummary` field on `preview_tax_close` and `get_tax_close_workflow` whenever `unresolvedCount > 0`.
- **Never** added to `candidateTaxLines`, `propertyTotals`, `bridge`, or `CloseSnapshot` totals.

---

### 3.7 Materiality-Grouped Tax Warnings (`MX-R3.1`)

**Files:** `src/lib/tax-warnings/group.ts` (NEW, pure), `src/lib/tax-warnings/contracts.ts`, `src/lib/tax-warnings/service.ts`, `src/lib/mcp/finance-tools.ts` (registration), `src/lib/tax-close/report.ts`, `src/lib/mcp/output-schemas.ts`

```ts
export type WarningMateriality = 'HIGH' | 'MEDIUM' | 'DE_MINIMIS'

export function materialityForCents(totalCents: number): WarningMateriality {
  const abs = Math.abs(totalCents)
  if (abs >= 100_000) return 'HIGH'        // >= $1,000.00
  if (abs >= 5_000) return 'MEDIUM'        // $50.00 – $999.99
  return 'DE_MINIMIS'                      // < $50.00
}
```

- `groupTaxWarnings(warnings)` groups by `(code, currency)`, sums `totalCents`, unions unique `transactionIds`, ranks **strictly** by `Math.abs(totalCents)` descending (severity stays a per-group field, never a sort key — `PROPERTY_TAX_TIMING` is `info` yet correctly ranks #1 on TY2025 at $81,542.45), and caps `sampleTransactionIds` at 10 per group (`hasMoreTransactions: boolean`).
- `list_tax_warnings` input adds `grouped?: boolean` (default `true` for MCP calls; `false` returns the exact legacy flat paginated shape) **and `code?: string`** (a warning code such as `PROPERTY_TAX_UNATTRIBUTED`, either mode). The `code` filter is the conversational drill-down: present the ranked groups, and only when the owner asks about one does the agent call `{ grouped: false, code }` for that group's paginated rows — one extra call, only on engagement, no confirmation dialogs. Filtering applies after `evaluateWarnings` and before grouping/pagination (in grouped mode `code` yields exactly one group). **Grouped-by-default is the one deliberate breaking-shape change in this SDD**: grouped rows replace `transactionIds` with `sampleTransactionIds`/`hasMoreTransactions`. `warningCount` keeps its current meaning (raw emit count) and a new `groupCount` carries the grouped cardinality, so existing consumers keying on `warningCount` do not silently change. The grouped output shape needs its own schema in `contracts.ts` (`groupedWarningOutput`) — reusing `taxWarningOutput` will fail strict output validation. In grouped mode `limit` caps the number of **groups** returned.
- **Embedded grouped warnings use a new loader, not a modified one.** Add `loadGroupedScopedTaxWarnings(db, userId, year, accountIds, options)` in `tax-warnings/service.ts` beside the existing `loadScopedTaxWarnings` (same `omitLegacy`/`through` options, same `WarningScanError` → `unavailable` degradation): it groups **before** any slicing, so group totals are exact — grouping post-slice in the MCP layer would undercount (the existing loader slices emits to 50 in code order, which can erase entire later groups; STANDARD_MILEAGE alone is 50 emits on TY2025). `report.ts` switches `TaxCloseReport.taxWarnings` to the new return type (only when `includeGuardrails && closeVelocityEnabled()`, as today); financial-statements and the `ScopedTaxWarnings` UI keep the flat loader untouched. The MCP output schema for `preview_tax_close`/`get_tax_close_workflow` `taxWarnings` becomes the grouped variant: `{ warningCount (raw), groupCount, groups (top 15), deMinimisGroupCount, unavailable? }`. Verified: `taxWarnings` never enters the snapshot payload (`snapshot.ts` has no such field), so grouping embedded warnings cannot perturb frozen hashes. `list_tax_warnings` standalone groups the same way (top `limit` groups) for one consistent agent experience.

---

### 3.8 Plain-English Tax Intake, Higher Cap & App URLs (`MX-R3.2`, `MX-R3.3`, `MX-R4.2`)

**Files:** `src/lib/mcp/tax-intake-policy.ts`, `src/lib/mcp/tax-intake-data.ts`, `src/lib/mcp/app-url.ts` (NEW)

1. **`SAMPLE_LIMIT`:** Change `const SAMPLE_LIMIT = 25` → `const SAMPLE_LIMIT = 100` in `src/lib/mcp/tax-intake-data.ts:14`.
2. **Concise plain-English questions (`tax-intake-policy.ts`):**
   - Keep all 11 existing `dimension` keys unchanged so saved `TaxIntakeProfile` rows stay 100% compatible.
   - Shorten each prompt to a single clear conversational question (≤ 220 chars), e.g.:
     - `filing_scope`: *"Are we preparing your 2025 rental schedule, a separate business return, or a clean handoff package for your CPA?"*
     - `entities`: *"Are these properties owned in your personal name, jointly with a spouse, or inside an LLC or trust?"*
     - `locations`: *"Which states or territories (such as Texas or Puerto Rico) did you live in or own rental properties in during 2025?"*
   - Cap `nextQuestions` to **2** items (down from 3).
   - Add pure clue detector `detectIntakeFollowUpClues(observations)` returning optional `suggestedFollowUps: Array<{ code: string; clue: string; prompt: string }>`:
     - Triggers `PUERTO_RICO_FOOTPRINT` when any account/project name matches `/\b(pr|puerto rico|banco pr|popular|dos marinas)\b/i` or `propertyProfile.state === 'PR'`: prompts confirming whether US federal + PR Hacienda (and any Act 60 / sourcing rules) apply—explicitly noting it is a clue, not a determination.
     - Triggers `HIGH_UNATTRIBUTED_SHARE` when an `UNATTRIBUTED` project holds >25% of calendar-year rows.
3. **Absolute `appUrl` helper (`src/lib/mcp/app-url.ts`):**
   ```ts
   export function resolveAppOrigin(): string | null {
     // MCP_RESOURCE_URL is already required (exact HTTPS /mcp URL), so its
     // origin is the reliable fallback; NEXT_PUBLIC_APP_URL wins when set.
     const raw = process.env.NEXT_PUBLIC_APP_URL || process.env.MCP_RESOURCE_URL || ''
     try {
       const url = new URL(raw)
       return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null
     } catch {
       return null
     }
   }

   export function withAppUrl(relativePath: string): string | undefined {
     const origin = resolveAppOrigin()
     return origin && relativePath.startsWith('/') ? `${origin}${relativePath}` : undefined
   }
   ```
   Attach optional `appUrl` alongside `reviewPath`, `deepLink`, and `downloadPath` (never embedding tokens; MCP instructions still prohibit fetching or forwarding download URLs).

---

### 3.9 Close Pagination & Payee Merge (`MX-R4.1`, `MX-R4.3`)

#### A. Paginated close reads (`src/lib/tax-close/service.ts`, `src/lib/mcp/tax-close-data.ts`)
- Extend `listCloseTransactions(userId, closeId, { limit = 100, offset = 0, allocationState = 'all' })`:
  - Deterministic sort: `orderBy: [{ date: 'desc' }, { id: 'desc' }]`.
  - Filter `allocationState`:
    - `'allocated'`: `id: { in: activeAllocatedTxIds }`
    - `'unresolved'`: `id: { notIn: [...activeAllocatedTxIds, ...matchedMovementTxIds] }` — note this DB-level filter is an **approximation** of `report.unresolvedItems`, which also flags allocated-but-stale/conflicting sets (`report.ts` reasons `allocation conflicts…`, `derived from a category/project that changed`). `list_close_unresolved_items` (backed by `assessTaxClose`) is the authoritative unresolved view; document the filter as "no active set and no matched movement" rather than "unresolved" to avoid two definitions of the same word.
  - Returns `{ items, count, totalCount, limit, offset, nextOffset, truncated }`.
- Add `list_close_unresolved_items({ closeId, limit = 100, offset = 0 })` backed by `assessTaxClose` so callers can page through all 900+ unresolved rows cleanly.

#### B. Payee merge (`src/lib/payees/merge.ts` — NEW, `src/lib/mcp/finance-data.ts`)
- `preview_payee_merge({ targetPayeeId, sourcePayeeIds })` (read-only, 1–10 distinct source IDs, none equal to target):
  - Verifies ownership of all payees (`userId`).
  - Counts transactions per source payee, earliest/latest transaction dates, whether any transaction falls on or before `PeriodLock.lockedThroughDate` (`lockedCount`), and vendor-link conflicts (e.g., source linked to Vendor A while target linked to Vendor B → `vendorConflict: true`, blocks apply until resolved).
  - Returns a deterministic `previewHash` (SHA-256 of sorted source IDs, target ID, transaction count, and vendor links).
- `apply_payee_merge({ targetPayeeId, sourcePayeeIds, expectedPreviewHash, idempotencyKey })` (`finance:write`):
  - Recomputes preview inside `prisma.$transaction` (`RepeatableRead`); rejects `409 STALE_PREVIEW` if hash differs, `409 PERIOD_LOCKED` if `lockedCount > 0`, `409 VENDOR_CONFLICT` if conflicting vendor links exist.
  - Updates `Transaction.payeeId = targetPayeeId` for all rows pointing to `sourcePayeeIds`, and re-points `CategorizationRule.payeeId` / `RuleSuggestion.payeeId` the same way — both relations are optional with Prisma's default `SetNull` on payee delete, so omitting this silently detaches live rules from their payee; inherits `vendorId` / `defaultCategoryId` onto target only if target is null and sources agree; deletes `sourcePayeeIds`.
  - **Idempotency + audit via `PayeeMergeReceipt` (§2.3), decided:** first look up `(userId, idempotencyKey)` — existing receipt with the same `previewHash` returns it unchanged (replay after sources are gone); existing receipt with a different hash is `409`. Otherwise insert the receipt (`mergedCount` = transactions re-pointed) **in the same transaction** as the re-pointing/deletes, so the merge and its audit record commit or roll back together. `LedgerChangeSet` reuse was rejected: its payload/fingerprint/review machinery assumes transaction-row edits and does not fit entity deletion.

---

## 4. MCP Tool Catalog Delta

Update `src/lib/mcp/finance-tools.ts`, `src/lib/mcp/output-schemas.ts`, and `docs/mcp-product-parity.md` (required: `src/lib/mcp/finance.test.ts` asserts parity-table completeness).

| Tool | Kind | Scope | Feature Flag | Notes |
|---|---|---|---|---|
| `update_tax_close` | Write (CAS) | `finance:write` | `MCP_TAX_CLOSE_ENABLED=1` | `MX-R1.1` |
| `create_vendor` | Write | `finance:write` | `TAX_1099_ENABLED=1` | `MX-R1.2`; no TIN field |
| `propose_categorization_rule_change_set` | Propose | `finance:write` | `MCP_FINANCE_CHANGE_SETS_ENABLED=1` + valid `MCP_RESOURCE_URL` | `MX-R1.3`; resolves via existing `resolve_transaction_change_set` (needs the v3 branches in §3.3) |
| `triage_tax_close_scope` | Read | `finance:read` | `MCP_TAX_CLOSE_ENABLED=1` | `MX-R2.1` |
| `attest_statement_period` | Write | `finance:write` | `MCP_TAX_CLOSE_ENABLED=1` + `MCP_STATEMENT_ATTESTATION_ENABLED=1` | `MX-R2.2` |
| `bulk_attest_zero_activity_periods` | Write | `finance:write` | `MCP_TAX_CLOSE_ENABLED=1` + `MCP_STATEMENT_ATTESTATION_ENABLED=1` | `MX-R2.2` |
| `list_close_unresolved_items` | Read | `finance:read` | `MCP_TAX_CLOSE_ENABLED=1` | `MX-R4.1` |
| `preview_payee_merge` | Read | `finance:read` | Always on | `MX-R4.3` |
| `apply_payee_merge` | Write (CAS + receipt) | `finance:write` | `MCP_DIRECT_APPROVAL_ENABLED=1` (or browser) | `MX-R4.3`; writes `PayeeMergeReceipt` (§2.3) |

**Modified existing tools (additive, except the `list_tax_warnings` grouped-by-default shape change noted in §3.7):**
- `get_finance_export`, `preview_finance_export` → add `excludingTransfersAndSettlements` + optional `appUrl`
- `propose_close_movements` → default `includeMatched: false`, adds `alreadyMatchedPairCount`
- `preview_tax_close`, `get_tax_close_workflow` → add `projectedSummary`, grouped `taxWarnings`, `ownerAttestedPeriods`
- `get_close_status` → add `counts.owner_attested`
- `list_close_transactions` → add `offset`, `allocationState`, `totalCount`, `nextOffset`
- `list_tax_warnings` → add `grouped` (default `true`), `code` drill-down filter, materiality tiers
- `get_tax_intake` → raise cap to 100, plain-English prompts, `nextQuestions` max 2, `suggestedFollowUps`
- `propose_transaction_change_set` → raise max rows `25 → 200`

---

## 5. Security, Privacy & Invariant Checklist

1. **Ownership isolation:** Every new query scopes by `userId` (and checks owned `Workspace`, `Account`, `Payee`, `Vendor`, `TaxClose`, `StatementPeriod` IDs). Missing or foreign IDs return uniform `404` / not-found errors.
2. **TIN boundary:** `create_vendor` and `update_vendor_tax_profile` strictly omit `taxId` and `taxIdCipher`; `tinStatus` is always `'PRESENT' | 'MISSING'`.
3. **Period lock enforcement:** `update_tax_close`, `propose_categorization_rule_change_set` (at both propose and apply time), `attest_statement_period`, `bulk_attest_zero_activity_periods`, and `apply_payee_merge` all check `assertDatesUnlocked()` in addition to Postgres `period-lock-guard.sql` triggers.
4. **Snapshot immutability:** `update_tax_close` never mutates or deletes `CloseSnapshot` rows; if a frozen draft snapshot exists and scope changes, existing `get_period_lock` / drift detection flags the drift transparently.
5. **No conflation of attestation with reconciliation:** `OWNER_ATTESTED` is a separate enum value, never counted in `reconciled`, and explicitly disclosed in workflow responses, exports, and sign-off screens.

---

## 6. Testing & Verification Plan

All pure logic is unit-tested in colocated `*.test.ts` files (`pnpm test`), plus Postgres transaction/lock tests (`*.postgres.ts`) and `pnpm validate:sql` for any raw SQL.

1. **Pure unit tests (Vitest):**
   - `src/lib/mcp/finance-report.test.ts`: verify `excludingTransfersAndSettlements` strips both `Account transfer` and `Credit card payment` while leaving `all` and `excludingCategorizedTransfers` exact to the cent.
   - `src/lib/tax-warnings/group.test.ts`: verify grouping, `abs(totalCents)` descending sort, and materiality thresholds (`$0.47` → `DE_MINIMIS`, `$2,191.34` → `HIGH`, `$25,873.69` → `HIGH`); verify the `code` filter returns one group's rows in flat mode and exactly one group in grouped mode, and that embedded grouping via `loadGroupedScopedTaxWarnings` totals match ungrouped sums (no slice-50 undercount).
   - `src/lib/tax-close/scope-triage.test.ts`: verify active/low/zero bucketing and sequential-mask clue detection on a 26-account GMAS-shaped fixture.
   - `src/lib/tax-close/report.test.ts`: verify `projectedSummary` never leaks into `candidateTaxLines` or breaks bridge identity (`grossNetCents === accountedNetCents`).
   - `src/lib/mcp/tax-intake-policy.test.ts`: verify all prompts ≤ 220 chars, `nextQuestions.length <= 2`, PR clue triggers without inferring residence.
2. **Service & Postgres invariant tests:**
   - `updateTaxClose`: stale `expectedUpdatedAt` → `409`; removing account with reconciled period or active allocation → `409`; removing unverified empty account → prunes 12 periods cleanly; finalized close → `409`.
   - `proposeCloseMovements`: once a match is applied, `proposeCloseMovements` returns `0` matches by default and `1` with `includeMatched: true`.
   - `createVendor`: duplicate name rejected unless `allowDuplicateName: true`; atomic `linkPayeeId` rolls back on foreign/already-linked payee; extra `taxId` key rejected by `z.strictObject`.
   - `attestStatementPeriod`: zero-activity attestation refused when ledger rows exist; balance attestation with $0.01 discrepancy lands in `MISMATCHED` with exact delta; locked period rejected with `409 PERIOD_LOCKED`.
   - `listCloseTransactions`: 1,101-row pagination with `limit: 250` across 5 pages yields all 1,101 unique IDs with zero duplicates.
   - `applyPayeeMerge`: rejects locked-period source rows and vendor conflicts; re-points transactions and deletes source payees atomically; retry with the same `idempotencyKey` + `previewHash` returns the stored `PayeeMergeReceipt` without re-applying, and the same key with a different hash is `409`.
   - `updateTaxClose`: changing `workspaceId` with active allocation sets → `409 WORKSPACE_IN_USE`; with zero active sets → succeeds.
3. **CI & parity checks:**
   - `pnpm lint && pnpm test && pnpm build`
   - `pnpm validate:sql` (if any raw SQL is added/modified)
   - `src/lib/mcp/finance.test.ts` (verifies `docs/mcp-product-parity.md` inventory completeness and flag gating)
4. **End-to-end synthetic replay:** Run a synthetic GMAS-shaped test account (`scripts/seed-mcp-test-account.ts`) through the complete MCP conversation flow (intake → scope triage → close update → bulk property attribution → rule categorization → bulk allocation → 1099 vendor creation & linking → zero-activity attestation → draft freeze) and confirm zero forced browser detours before TIN entry and final sign-off.

---

## 7. Rollout & Approval Gates

1. **Gate 1 (Phase A — Zero DDL):** Merge Phase A PR, run CI, complete the C2 release checklist (`docs/c2-release-review.md`: retention/erasure verified, designated test-account pass), obtain owner approval to set `MCP_FINANCE_CHANGE_SETS_ENABLED=1` on Fly.io, and run the one-time `Account.lastImportAt` backfill SQL against Neon.
2. **Gate 2 (Phase B — `TaxClose.propertyOwners` DDL):** Obtain explicit owner approval before `DIRECT_URL=... pnpm db:push` on Neon, then deploy Phase B (`update_tax_close`, `create_vendor`, `propose_categorization_rule_change_set`).
3. **Gate 3 (Phase C — `StatementPeriodStatus` enum + attestation columns + `PayeeMergeReceipt` table):** Obtain explicit owner approval before `DIRECT_URL=... pnpm db:push`, verify `docs/sql/period-lock-guard.sql` against throwaway Postgres, deploy with `MCP_STATEMENT_ATTESTATION_ENABLED=0`, test on synthetic account, then enable flag with owner approval.
