# SDD: Schedule E Workpapers, Phase 3 Property Accounting & MCP Hardening

> **Implementation status (shipped):** R0–R3 were implemented and deployed 2026-12-13 (commits `7537b39`…`73138f9`; companion PRD/SDD committed in `01ebb20`). ES-R4's servicer-balance anchor comparison, open at ship time, is implemented in §4.4 below (`EscrowBalanceAnchor`, `compareEscrowAnchors`, `ESCROW_ANCHOR_MISMATCH`, attended `/escrow/anchors` routes; commits `4ba1e89` core, `8a2f434` wiring). The §5.2 `get_escrow_rollforward` "mismatch flags" are now delivered as `anchor` / `anchorComparisons`. Prod DDL for the new table was applied 2026-12-13 (Neon prepare/complete flow, purely additive), the period-lock guard was reapplied (20 guarded tables), and the full stack was deployed in `cf2dcf0` (CI + Fly Deploy `completed/success`; `/api/health` ok) — no part of this SDD remains unimplemented.

**Status:** Implemented · **Date:** 2026-12-12 · **Companion:** [PRD](./prd-schedule-e-phase3-and-mcp-hardening.md) · **Builds on:** [`sdd-accounting-depth-and-close-velocity.md`](./sdd-accounting-depth-and-close-velocity.md), [`finance-mcp.md`](../finance-mcp.md), [`tax-close-final-approval.md`](../tax-close-final-approval.md).

---

## 1. Architecture & Constraints

### 1.1 Ground-Truth Constraints Verified in Current Codebase
1. **Prisma v7 + `PrismaNeon`:** Import from `@/generated/prisma/client`. All multi-table writes use `prisma.$transaction` with `Serializable` isolation + `isSerializationConflict` retry where CAS/versioning applies.
2. **Integer cents in pure engines; `Decimal` in DB / `decimal.js` at edges:** All pure calculation modules (`tax-close/`, `debts/`, `fixed-assets/`, `mileage/`, `financial-statements/`) operate on integer `Cents` (`number` validated by `assertCents`) and `BigInt` for multiplication/division/largest-remainder apportionment.
3. **Table & column `@map` traps:** `Workspace` maps to `"Project"`, `workspaceId` maps to `"projectId"` in raw SQL (`docs/sql/*.sql`). Every raw SQL change must pass `pnpm validate:sql`.
4. **Period-lock enforcement:** `docs/sql/period-lock-guard.sql` enforces `lockedThroughDate` via Postgres triggers; every new dated table (`FixedAsset`, `DepreciationEntry`, `EscrowEntry`, `MileageTrip`) MUST have both service-layer `assertNotLocked()` checks and trigger coverage in `period-lock-guard.sql`.
5. **Snapshot immutability:** `buildTaxCloseWorkbook()` and `renderFinancialStatementsXlsx/Pdf()` read **only** persisted snapshot JSON. Legacy `taxMapVersion: '2025.1'` snapshots must render **byte-identically** after all changes.
6. **UI consolidation (2026-12-11):** Everyday pages stay clean; tax configuration lives under `/tax` (Tax Hub), `/tax-close/[closeId]`, `/fixed-assets`, and `/mileage`. Every new page ships a `page.capabilities.ts` sidecar (`pnpm run build:capabilities --check`).
7. **API & MCP wrappers:** Standard authenticated routes use `authedRoute` (`src/lib/api-handler.ts`); human-only routes use `attendedRoute` (cookie session, no `Authorization` header, exact same origin). MCP tools use typed Zod `outputSchema` in `src/lib/mcp/output-schemas.ts`.

### 1.2 New & Modified Module Layout

```text
src/lib/
  mcp/
    finance-data.ts                # MOD: add serializeAccount(); audit all Date fields
    finance-tools.ts               # MOD: wire serializeAccount() in list/create/update_account; register Phase 3 tools
    output-schemas.ts              # MOD: schemas for Schedule E, proration, fixed assets, escrow, mileage
    serialization-contract.test.ts # NEW: automated Date/timestamp contract test across all MCP tools
  tax-close/
    schedule-e.ts                  # NEW (pure): CategoryGroup/override → IRS Schedule E Lines 3–21 + Line 19 detail
    proration.ts                   # NEW (pure): BigInt largest-remainder shared-overhead proration
    proration-service.ts           # NEW: CRUD/versioning for OverheadProrationPolicy
    report.ts                      # MOD: assemble scheduleE + prorationSchedule; bump TAX_MAP_VERSION='2026.1'; XLSX tabs
  fixed-assets/
    macrs-tables.ts                # NEW (pure): IRS Pub 946 GDS tables (27.5yr, 39yr, 15yr, 7yr, 5yr) + mid-quarter test
    depreciation.ts                # NEW (pure): recommended schedule, monthly spread, disposal gain/loss
    service.ts                     # NEW: CRUD, attended promote(), postDepreciation(), dispose(), convertLegacyItems()
  debts/
    payment-splits.ts              # MOD (pure): 3-way P/I/E split math + escrow-aware Form 1098 true-up
    escrow.ts                      # NEW (pure): EscrowEntry roll-forward & Schedule E line mapping for disbursements
    escrow-service.ts              # NEW: CRUD & cascade-safe split-linked EscrowEntry management
  mileage/
    rates.ts                       # NEW (pure): versioned IRS standard mileage rates (tenths of a cent)
    calc.ts                        # NEW (pure): trip & period deduction calculation
    service.ts                     # NEW: CRUD, tax-close summary, period-lock checks
  financial-statements/
    non-cash.ts                    # MOD: extend NonCashItem union with DEPRECIATION, DISPOSAL_GAIN_LOSS, ESCROW_DISBURSEMENT
    balance-sheet.ts               # MOD: single-source fixed assets, Escrow Reserve asset, 8th attribution bucket (`escrow`)
  tax-warnings/
    registry.ts                    # MOD: wire MileageTrip into MIXED_MILEAGE_AND_ACTUAL_AUTO; add MID_QUARTER_REQUIRED
```

---

## 2. Workstream 1 — MCP Serialization Fix & Contract Audit

### 2.1 Root Cause
In `src/lib/mcp/finance-data.ts`:
```ts
export const accountSelect = {
  id: true, name: true, type: true, currency: true, institutionSchemaId: true, lastImportAt: true,
} satisfies Prisma.AccountSelect
```
In `src/lib/mcp/finance-tools.ts` (lines 285–296), `list_accounts`, `create_account`, and `update_account` return raw Prisma rows selected with `accountSelect`. Prisma returns `lastImportAt` as a JavaScript `Date | null`, while `src/lib/mcp/output-schemas.ts` line 30 validates `lastImportAt: timestamp.nullable()` (requiring an ISO-8601 string). Unit tests in `src/lib/mcp/finance.test.ts` never caught this because every account mock passed `lastImportAt: null`.

### 2.2 Fix Design
1. Add `serializeAccount` in `src/lib/mcp/finance-data.ts`:
   ```ts
   type AccountRow = Prisma.AccountGetPayload<{ select: typeof accountSelect }>
   export function serializeAccount(row: AccountRow) {
     return { ...row, lastImportAt: row.lastImportAt?.toISOString() ?? null }
   }
   ```
2. Apply `serializeAccount` in `src/lib/mcp/finance-tools.ts`:
   * `list_accounts`: map `result.items.map(serializeAccount)`
   * `create_account`: `serializeAccount(await prisma.account.create(...))`
   * `update_account`: `serializeAccount(await prisma.account.update(...))`
3. **Full-catalog Date audit:** Inspect every tool in `finance-tools.ts`, `tax-close-data.ts`, `financial-statements-data.ts`, `obligations-data.ts`, `studio-data.ts`, and `tax-intake-data.ts` where `output-schemas.ts` declares `timestamp` or `day`. Ensure all Prisma `Date` fields are explicitly `.toISOString()` (for `timestamp`) or `.toISOString().slice(0, 10)` (for `day`).
4. **Regression tests:**
   * Update `src/lib/mcp/finance.test.ts` account fixtures to include a non-null `lastImportAt: new Date('2026-04-25T13:01:39.039Z')` for `list_accounts` and `update_account`.
   * Add `src/lib/mcp/serialization-contract.test.ts` that recursively checks no structured MCP response contains `instanceof Date` values and validates every tool response against its `outputSchema`.

---

## 3. Data Model Changes (`prisma/schema.prisma`)

All changes are additive and safe for zero-downtime `prisma db push` (no destructive enum renames or column drops):

```prisma
// 1. Enum additions
enum StatementRole {
  // ... existing values ...
  ESCROW                // signed: contributions negative, refunds positive
  ASSET_SALE_PROCEEDS   // investing inflow from a fixed-asset disposal
}

enum ScheduleELine {
  LINE_3_RENTS
  LINE_4_ROYALTIES
  LINE_5_ADVERTISING
  LINE_6_AUTO_TRAVEL
  LINE_7_CLEANING_MAINTENANCE
  LINE_8_COMMISSIONS
  LINE_9_INSURANCE
  LINE_10_LEGAL_PROFESSIONAL
  LINE_11_MANAGEMENT_FEES
  LINE_12_MORTGAGE_INTEREST
  LINE_13_OTHER_INTEREST
  LINE_14_REPAIRS
  LINE_15_SUPPLIES
  LINE_16_TAXES
  LINE_17_UTILITIES
  LINE_18_DEPRECIATION
  LINE_19_OTHER
}

// 2. Category optional override (nullable; null uses canonical CategoryGroup mapping)
// On model Category:
//   scheduleELineOverride ScheduleELine?

// 3. Shared-Overhead Proration (Track J / R10.3)
enum ProrationMethod {
  EQUAL
  UNIT_COUNT
  SQUARE_FOOTAGE
  GROSS_RENT_SHARE
  CUSTOM_WEIGHTS
}

model OverheadProrationPolicy {
  id                 String          @id @default(cuid())
  userId             String
  taxCloseId         String          @unique
  taxClose           TaxClose        @relation(fields: [taxCloseId], references: [id], onDelete: Cascade)
  revision           Int             @default(1)
  method             ProrationMethod
  targetWorkspaceIds String[]
  customWeights      Json?           // Record<workspaceId, positive integer>
  timeWeighted       Boolean         @default(true)
  includeLand        Boolean         @default(false)
  updatedByUserId    String
  createdAt          DateTime        @default(now())
  updatedAt          DateTime        @updatedAt

  @@index([userId])
}

// 4. Fixed Assets & MACRS Depreciation (Track J / R10.1)
enum FixedAssetClass {
  LAND
  RESIDENTIAL_RENTAL_BUILDING
  NONRESIDENTIAL_BUILDING
  QUALIFIED_IMPROVEMENT_PROPERTY
  LAND_IMPROVEMENT
  RENTAL_PERSONAL_PROPERTY
  VEHICLE
  OFFICE_EQUIPMENT
  OFFICE_FURNITURE
  OTHER
}

enum DepreciationMethod {
  SL
  DB200
  DB150
  NONE
}

enum DepreciationConvention {
  MID_MONTH
  HALF_YEAR
  MID_QUARTER
  NONE
}

model FixedAsset {
  id                           String                 @id @default(cuid())
  userId                       String
  workspaceId                  String?                @map("projectId")
  name                         String
  assetClass                   FixedAssetClass
  method                       DepreciationMethod
  convention                   DepreciationConvention
  recoveryMonths               Int?                   // null for LAND / NONE
  currency                     String                 @default("USD")
  placedInServiceDate          DateTime               @db.Date
  costBasis                    Decimal                @db.Decimal(14, 2)
  bonusPct                     Int                    @default(0)
  section179                   Decimal                @default(0) @db.Decimal(14, 2)
  electionSource               String?                // FORM_4562 | PREPARER
  priorAccumulatedDepreciation Decimal                @default(0) @db.Decimal(14, 2)
  priorAsOfDate                DateTime?              @db.Date
  disposedDate                 DateTime?              @db.Date
  saleProceeds                 Decimal?               @db.Decimal(14, 2)
  provenance                   String                 // APP | OWNER_STATED | CONVERTED
  evidence                     String?
  sources                      FixedAssetSource[]
  depreciationEntries          DepreciationEntry[]
  createdAt                    DateTime               @default(now())
  updatedAt                    DateTime               @updatedAt

  @@index([userId, workspaceId])
}

model FixedAssetSource {
  id            String     @id @default(cuid())
  fixedAssetId  String
  fixedAsset    FixedAsset @relation(fields: [fixedAssetId], references: [id], onDelete: Cascade)
  userId        String
  lineKey       String     @unique // transactionId or `${transactionId}:${splitId}`
  transactionId String
  splitId       String?
  amount        Decimal    @db.Decimal(14, 2)

  @@index([transactionId])
}

model DepreciationEntry {
  id           String     @id @default(cuid())
  fixedAssetId String
  fixedAsset   FixedAsset @relation(fields: [fixedAssetId], references: [id], onDelete: Cascade)
  userId       String
  month        String     // 'YYYY-MM'
  amount       Decimal    @db.Decimal(14, 2) // positive magnitude
  basis        String     // RECOMMENDED | PREPARER
  postedAt     DateTime   @default(now())

  @@unique([fixedAssetId, month])
  @@index([userId, month])
}

// 5. PITI Mortgage Escrow (Track F / R6.3)
enum EscrowMode {
  NONE
  FIXED_MONTHLY
  PER_PAYMENT_OVERRIDE
}

// On model DebtPaymentRule (additive nullable/default columns):
//   escrowMode        EscrowMode @default(NONE)
//   scheduledEscrow   Decimal?   @db.Decimal(14, 2)
//   escrowCategoryId  String?

enum EscrowEntryKind {
  OPENING_BALANCE
  INITIAL_FUNDING
  CONTRIBUTION
  TAX_DISBURSEMENT
  INSURANCE_DISBURSEMENT
  PMI_DISBURSEMENT
  HOA_DISBURSEMENT
  OTHER_DISBURSEMENT
  REFUND
  ADJUSTMENT
}

model EscrowEntry {
  id            String            @id @default(cuid())
  userId        String
  debtId        String
  debt          Debt              @relation(fields: [debtId], references: [id], onDelete: Cascade)
  workspaceId   String?           @map("projectId")
  date          DateTime          @db.Date
  kind          EscrowEntryKind
  amount        Decimal           @db.Decimal(14, 2) // positive magnitude; sign derived from kind
  currency      String            @default("USD")
  sourceSplitId String?           @unique
  sourceSplit   TransactionSplit? @relation(fields: [sourceSplitId], references: [id], onDelete: Cascade)
  evidence      String?
  provenance    String            @default("APP") // APP | SPLIT_APPLY | OWNER_STATED
  createdAt     DateTime          @default(now())
  updatedAt     DateTime          @updatedAt

  @@index([userId, debtId, date])
  @@index([workspaceId, date])
}

// 6. Mileage Log (Track J / R10.2)
model MileageTrip {
  id           String   @id @default(cuid())
  userId       String
  workspaceId  String?  @map("projectId")
  date         DateTime @db.Date
  origin       String
  destination  String
  purpose      String
  miles        Decimal  @db.Decimal(8, 2) // one-way; doubled if roundTrip
  roundTrip    Boolean  @default(false)
  vehicleLabel String
  recordedAs   String   // CONTEMPORANEOUS | RECONSTRUCTED
  provenance   String   // APP | OWNER_STATED
  notes        String?
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  @@index([userId, date])
  @@index([workspaceId])
}
```

### 3.1 SQL Triggers (`docs/sql/period-lock-guard.sql`)
Extend `period-lock-guard.sql` (re-applied after `db push`, validated by `pnpm validate:sql` and disposable-Postgres tests) to guard:
* `FixedAsset`: reject `INSERT`/`UPDATE`/`DELETE` when `placedInServiceDate <= lockedThroughDate` or `disposedDate <= lockedThroughDate` (allow metadata-only `evidence`/`name` edits).
* `DepreciationEntry`: reject `INSERT`/`UPDATE`/`DELETE` when `(month || '-01')::date <= lockedThroughDate` (last day of month `<= lockedThroughDate` or month overlaps lock).
* `EscrowEntry`: reject `INSERT`/`UPDATE`/`DELETE` when `date <= lockedThroughDate`.
* `MileageTrip`: reject `INSERT`/`UPDATE`/`DELETE` when `date <= lockedThroughDate` (allow `notes` edit only, mirroring `Transaction`).

---

## 4. Core Engines & Mathematical Invariants

### 4.1 Schedule E Lines 3–21 Assembly (`src/lib/tax-close/schedule-e.ts`)

#### Canonical Mapping Precedence
For each allocated `rent_income` or `expense` line (linked to its resolved ledger `Category` and `CategoryGroup`):
1. If `treatment === 'rent_income'`:
   * Category named `Royalties` → `LINE_4_ROYALTIES`
   * All other `rent_income` → `LINE_3_RENTS`
2. If `treatment === 'expense'`:
   * Explicit `Category.scheduleELineOverride` wins if set.
   * Otherwise map by normalized `CategoryGroup.name` (case-insensitive canonical table matching `seed-categories.ts`):
     * `Advertising` → `LINE_5_ADVERTISING`
     * `Auto & travel` / `Car & truck expenses` → `LINE_6_AUTO_TRAVEL`
     * `Cleaning & maintenance` / `Landscaping & grounds` → `LINE_7_CLEANING_MAINTENANCE`
     * `Commissions` → `LINE_8_COMMISSIONS`
     * `Insurance` → `LINE_9_INSURANCE`
     * `Legal & other professional fees` → `LINE_10_LEGAL_PROFESSIONAL`
     * `Management fees` → `LINE_11_MANAGEMENT_FEES`
     * `Mortgage interest` → `LINE_12_MORTGAGE_INTEREST`
     * `Other interest` → `LINE_13_OTHER_INTEREST`
     * `Repairs` → `LINE_14_REPAIRS`
     * `Supplies` → `LINE_15_SUPPLIES`
     * `Taxes` → `LINE_16_TAXES`
     * `Utilities` → `LINE_17_UTILITIES`
     * `Depreciation & Section 179` → `LINE_18_DEPRECIATION`
     * `HOA & condo fees`, `Tenant-related expenses`, `Office expense`, `Other expenses`, or any user-created group → `LINE_19_OTHER` (retaining `{ groupName, categoryName }` for Line 19 itemization).

#### Non-Cash Schedule E Additions (Explicitly Segregated from Cash Bridge)
| Source | Target Schedule E Line | Basis / Disclosure |
|---|---|---|
| `SecurityDepositEvent` (`RETAINED_AS_INCOME` / `APPLIED_TO_RENT`) | `LINE_3_RENTS` | Non-cash deposit income |
| `MileageTrip` deduction for `taxYear` | `LINE_6_AUTO_TRAVEL` | Non-cash standard mileage (per property; `SHARED_OVERHEAD` trips enter proration pool if policy active) |
| `EscrowEntry` disbursements (`TAX_DISBURSEMENT`, `INSURANCE_DISBURSEMENT`, `PMI_DISBURSEMENT`, `HOA_DISBURSEMENT`, `OTHER_DISBURSEMENT`) | `LINE_16_TAXES`, `LINE_9_INSURANCE`, `LINE_19_OTHER` | Non-cash servicer escrow disbursement |
| `DepreciationEntry` posted for `taxYear` (or legacy `BalanceItem` Δ if no `FixedAsset`s on property) | `LINE_18_DEPRECIATION` | Non-cash depreciation (*"Form 4562 governs"*) |

#### Output Structure (`ScheduleEWorkpaper`)
For each `STANDARD` property (and an optional `SHARED_OVERHEAD` column when unprorated):
```ts
type ScheduleELineRow = {
  lineCode: ScheduleELine
  lineNumber: number              // 3..19
  label: string
  directCashCents: Cents          // ties to bank bridge
  directNonCashCents: Cents       // deposit income, mileage, escrow disb, depreciation
  proratedOverheadCents: Cents    // 0 when no OverheadProrationPolicy
  totalCents: Cents               // directCash + directNonCash + proratedOverhead
}
```
Plus:
* `line19Detail`: `{ workspaceId, description, directCashCents, directNonCashCents, proratedOverheadCents, totalCents }[]`
* `line20TotalExpensesCents = Σ(Lines 5..19 totalCents)`
* `line21CandidateNetCents = (Line 3 + Line 4) − Line 20`

#### Core Invariants
1. **Cash-bridge tie:** Across all `STANDARD` + `SHARED_OVERHEAD` units, `Σ(directCashCents on Lines 3–4)` and `Σ(directCashCents on Lines 5–19)` equal `candidateTaxLines.rentIncomeCents` and `candidateTaxLines.expenseCents` to the exact cent.
2. **Line 19 exactness:** For every property, `Σ(line19Detail.totalCents) === line19.totalCents`.
3. **Proration exactness:** For every Schedule E line, `Σ(proratedOverheadCents across target properties) === sharedOverheadLineTotalCents`.
4. **Snapshot compatibility:** `TAX_MAP_VERSION` bumps to `'2026.1'`. `buildTaxCloseWorkbook()` appends `Schedule E`, `Line 19 Detail`, `Proration Schedule`, `Fixed Assets (4562)`, and `Mileage Log` sheets **only when their keys exist in `snapshot.totals`**, keeping `'2025.1'` snapshots byte-identical.

---

### 4.2 Shared-Overhead Proration Engine (`src/lib/tax-close/proration.ts`)

1. **Eligible pool:** All candidate expense lines (cash + `SHARED_OVERHEAD` mileage) on `SHARED_OVERHEAD` workspaces in the close, grouped by `(ScheduleELine, line19Description?)`.
2. **Eligible targets:** `isScheduleUnit(ws)` properties in `policy.targetWorkspaceIds`. Exclude `PropertyProfile.propertyType === 'LAND'` unless `policy.includeLand === true`.
3. **Weight computation (positive integers in BigInt):**
   * `EQUAL`: `1`
   * `UNIT_COUNT`: `count(Unit)` (must be ≥ 1; else error naming property)
   * `SQUARE_FOOTAGE`: `Σ unit.sqft` falling back to property sqft (must be > 0; else error)
   * `GROSS_RENT_SHARE`: property's candidate `LINE_3_RENTS` total in cents (if all targets are 0 → return error asking owner to pick another method)
   * `CUSTOM_WEIGHTS`: owner-supplied positive integer per workspace
   * If `timeWeighted`: multiply each weight by `daysOwnedInTaxYear(purchaseDate, disposedDate, taxYear)` (missing `purchaseDate` defaults to full year `365/366` with warning `MISSING_PURCHASE_DATE`).
4. **Apportionment (BigInt largest remainder):**
   * For group total `T` (cents) and total weight `W = Σ w_i`:
   * `base_i = floor(|T| × w_i / W)`
   * `rem_i = (|T| × w_i) mod W`
   * Distribute `|T| − Σ base_i` leftover cents in descending `rem_i`, breaking exact ties by `workspaceId` ascending.
   * Re-apply sign of `T`. Invariant: `Σ share_i === T`.

---

### 4.3 Fixed Assets & MACRS Engine (`src/lib/fixed-assets/depreciation.ts`)

#### Recovery Defaults by `FixedAssetClass`
| Class | Default Method | Convention | Recovery Months | Pub 946 Table |
|---|---|---|---|---|
| `LAND` | `NONE` | `NONE` | `null` | Never depreciated |
| `RESIDENTIAL_RENTAL_BUILDING` | `SL` | `MID_MONTH` | `330` (27.5 yr) | Table A-6 |
| `NONRESIDENTIAL_BUILDING` | `SL` | `MID_MONTH` | `468` (39 yr) | Table A-7a |
| `QUALIFIED_IMPROVEMENT_PROPERTY` | `SL` | `HALF_YEAR` | `180` (15 yr) | Table A-8 |
| `LAND_IMPROVEMENT` | `DB150` | `HALF_YEAR` | `180` (15 yr) | Table A-1 / A-2–A-5 |
| `RENTAL_PERSONAL_PROPERTY` | `DB200` | `HALF_YEAR` | `60` (5 yr) | Table A-1 / A-2–A-5 |
| `VEHICLE` | `DB200` | `HALF_YEAR` | `60` (5 yr) | Table A-1 (listed property warning) |
| `OFFICE_EQUIPMENT` | `DB200` | `HALF_YEAR` | `60` (5 yr) | Table A-1 |
| `OFFICE_FURNITURE` | `DB200` | `HALF_YEAR` | `84` (7 yr) | Table A-1 |

#### Pure Math & Elections
1. **Depreciable basis:**
   * `after179 = costBasisCents − section179Cents` (refuse if `< 0`)
   * `bonusCents = roundHalfUp(after179 × bonusPct / 100)`
   * `depreciableBasis = after179 − bonusCents`
2. **Mid-quarter check (`checkMidQuarterConvention`):**
   * Across all non-real-property assets placed in service in `taxYear` (excluding `LAND`, `RESIDENTIAL_RENTAL_BUILDING`, `NONRESIDENTIAL_BUILDING`), if `Q4Basis × 100 > totalNonRealBasis × 40`, emit warning `MID_QUARTER_REQUIRED` and allow switching those assets' convention to `MID_QUARTER`.
3. **Year-by-year schedule:**
   * Uses IRS Pub 946 percentage tables stored as exact basis-points (`100_000` scale) in `macrs-tables.ts` (avoiding floating-point drift on 27.5-yr and 39-yr schedules) with remaining-basis cap so `Σ annual + bonus + §179 <= costBasisCents` always.
   * For assets onboarded mid-life (`priorAccumulatedDepreciation > 0` at `priorAsOfDate`), remaining basis is `costBasisCents − priorAccumulatedDepreciationCents`; prior years are marked `PRIOR_CARRYOVER` and never re-posted.
4. **Monthly posting (`spreadAnnualDepreciation`):**
   * Spreads an approved annual figure (`RECOMMENDED` or `PREPARER`) across active months in the tax year (placed-in-service month through December or disposal month) using largest-remainder apportionment, writing `DepreciationEntry` rows with unique `(fixedAssetId, 'YYYY-MM')`.
5. **Attended Promotion (`promoteLinesToFixedAsset`):**
   * Single `Serializable` Prisma `$transaction`:
     1. Verify period lock for every source line date.
     2. Verify no `FixedAssetSource.lineKey` already exists (prevents double-capitalizing).
     3. Verify CAS (`splitRevision` / `updatedAt`) on source transactions.
     4. Create `FixedAsset` + `FixedAssetSource[]`.
     5. Reclassify each source transaction or split line to the owner-chosen `CAPITAL_PURCHASE`-role category.
6. **Single-Source Rule (`balance-sheet.ts` & `income-statement.ts`):**
   * For each `workspaceId`: if any `FixedAsset` exists, **ignore** legacy `BalanceItem` rows of kinds `FIXED_ASSET_COST`, `IMPROVEMENTS`, `ACCUMULATED_DEPRECIATION` for that workspace and derive gross cost, accumulated depreciation, and period depreciation exclusively from `FixedAsset` + `DepreciationEntry`.
   * `convertLegacyItems(workspaceId)` checks `newNBV === legacyNBV` at conversion date; any mismatch requires an explicit owner explanation recorded on the conversion event.
7. **Disposal & Equity Tie:**
   * Setting `disposedDate` + `saleProceeds` computes `nbv = costBasis − totalPostedAndPriorDepr` and `gainLoss = saleProceeds − nbv`, emitting a `DISPOSAL_GAIN_LOSS` non-cash item.
   * `balance-sheet.ts` updates `fixedAssets` attribution to:
     `fixedAssets = Δ(cost + improvements) + A_removed + Σ CAPITAL_PURCHASE + Σ ASSET_SALE_PROCEEDS − G`
     so `Σ attribution === Δ` remains exact.

---

### 4.4 PITI Escrow Engine (`src/lib/debts/payment-splits.ts` & `src/lib/debts/escrow.ts`)

#### 3-Way PITI Split Extension
Extend `DebtPaymentSplitOptions` in `src/lib/debts/payment-splits.ts`:
```ts
escrow?: {
  mode: 'NONE' | 'FIXED_MONTHLY' | 'PER_PAYMENT_OVERRIDE'
  scheduledEscrowCents: Cents
  /** Optional per-transaction escrow overrides (e.g. post-escrow-analysis payment change). */
  overridesByTransactionId?: Record<string, Cents>
}
```
Algorithm for `mode !== 'NONE'`:
1. For each matched outflow `payment_k` (`magnitude_k = -amountCents_k`):
   * Resolve `escrow_k = overridesByTransactionId[txId] ?? scheduledEscrowCents`.
   * Validate `0 <= escrow_k < magnitude_k` (otherwise reject with `DebtPaymentSplitError`).
   * Compute `piMagnitude_k = magnitude_k − escrow_k`.
   * Flag `ESCROW_OR_PAYMENT_CHANGE` when `|magnitude_k − (scheduledPaymentCents)| > 100` AND no explicit override is provided (preventing silent misattribution of an escrow-analysis increase to extra principal).
2. Run the existing anchored principal/interest engine over `piMagnitude_k`:
   * `S_pi = Σ piMagnitude_k`
   * `P = B(a₁) − B(a₂)` (strictly from lender debt balance anchors)
   * `I = S_pi − P` (refuse if `I < 0` or `P < 0`)
   * Apportion `I` across declining-balance weights; apply optional Form 1098 Box 1 true-up on the final payment of the tax year (`I_1098 − Σ I_k`), keeping `escrow_k` untouched!
3. Emit up to 3 `DebtPaymentSplitLine` entries per transaction (`PRINCIPAL` with `debtId`, `INTEREST`, `ESCROW`), guaranteeing:
   `principal_k + interest_k + escrow_k === magnitude_k` (exact integer cents).

#### Atomic Apply & Cascade Integrity
When `resolveDebtPaymentSplitBatch` applies a PITI batch:
* Writes `TransactionSplit` lines via `setTransactionSplits` (with CAS `splitRevision` + period lock).
* For every `ESCROW` split line written, inserts a corresponding `EscrowEntry` (`kind: 'CONTRIBUTION'`, `sourceSplitId: split.id`, `provenance: 'SPLIT_APPLY'`).
* Because `EscrowEntry.sourceSplitId` has a real FK `onDelete: Cascade` to `TransactionSplit.id`, re-splitting or unsplitting the transaction later automatically cleans up the linked `EscrowEntry` — zero orphans.

#### Escrow Roll-Forward & Balance Sheet 8th Bucket (`src/lib/debts/escrow.ts`)
* Signed contribution to Escrow Reserve asset:
  * Increases (`+`): `OPENING_BALANCE`, `INITIAL_FUNDING`, `CONTRIBUTION`, positive `ADJUSTMENT`
  * Decreases (`−`): `TAX_DISBURSEMENT`, `INSURANCE_DISBURSEMENT`, `PMI_DISBURSEMENT`, `HOA_DISBURSEMENT`, `OTHER_DISBURSEMENT`, `REFUND`
* Disbursement → Non-Cash Expense & Schedule E mapping:
  * `TAX_DISBURSEMENT` → non-cash expense (`Taxes` / `LINE_16_TAXES`)
  * `INSURANCE_DISBURSEMENT` → non-cash expense (`Insurance` / `LINE_9_INSURANCE`)
  * `PMI_DISBURSEMENT` → non-cash expense (`Insurance` / `LINE_9_INSURANCE` or `Other` per IRS rules — default `LINE_9_INSURANCE` with label `"Private mortgage insurance (escrow)"`)
  * `HOA_DISBURSEMENT` / `OTHER_DISBURSEMENT` → non-cash expense (`LINE_19_OTHER`)
* **Balance Sheet equity tie (`balance-sheet.ts`):**
  * `NA(t) = B(t) + FA(t) + Escrow(t) + OA(t) − Debt(t) − DepositsHeld(t) − OL(t)`
  * `NI` includes `−Σ EscrowDisbursements` (non-cash expense, where `EscrowDisbursements ≥ 0` is positive magnitude).
  * 8th attribution bucket: `escrow = ΔEscrow + Σ ESCROW_bucket + Σ EscrowDisbursements` (where `ESCROW_bucket` is signed cash activity: contributions negative, refunds positive).
  * **Sign verification:**
    * Contribution `C`: `ΔB = −C`, `Σ ESCROW_bucket = −C`, `ΔEscrow = +C`, `Disbursements = 0` → `Δ = 0` and `escrow = (+C) + (−C) + 0 = 0`.
    * Servicer disbursement `D`: `ΔB = 0`, `Σ ESCROW_bucket = 0`, `ΔEscrow = −D`, `NI = −D`, `Disbursements = +D` → `Δ = (−D) − (−D) = 0` and `escrow = (−D) + 0 + (+D) = 0`.
    * Escrow surplus refund `R`: `ΔB = +R`, `Σ ESCROW_bucket = +R`, `ΔEscrow = −R`, `Disbursements = 0` → `Δ = 0` and `escrow = (−R) + (+R) + 0 = 0`.
    * Unrecorded cash escrow outflow `C`: `ΔB = −C`, `Σ ESCROW_bucket = −C`, `ΔEscrow = 0` → `Δ = −C` and `escrow = −C === Δ` (surfaced cleanly in difference attribution, never hidden).
* **Servicer-balance anchors (ES-R4):** `EscrowBalanceAnchor` stores dated servicer-stated balances (one per debt + date; re-recording a date corrects it). `compareEscrowAnchors` compares the ledger balance computed **at the anchor date** with the stated balance (`mismatch = computed − servicer`), so later activity never creates a false mismatch. Balance Sheet emits `ESCROW_ANCHOR_MISMATCH` for a debt's latest anchor ≤ as-of when it disagrees (readiness warning carries amounts); recording stays attended/app-only (`/escrow/anchors`), while `get_escrow_rollforward` exposes `anchor` + `anchorComparisons` read-only. Anchors are period-lock checked in the service and covered by the `period-lock-guard.sql` trigger (the `requirePeriodLockGuard` count list is intentionally unchanged, as for the other R2/R3 tables).

---

### 4.5 Mileage Engine (`src/lib/mileage/rates.ts` & `calc.ts`)

```ts
export const IRS_MILEAGE_RATES: readonly {
  from: string; to: string; rateTenthCents: number; source: string
}[] = [
  { from: '2024-01-01', to: '2024-12-31', rateTenthCents: 670, source: 'IR-2023-239' },
  { from: '2025-01-01', to: '2025-12-31', rateTenthCents: 700, source: 'IR-2024-312' },
  { from: '2026-01-01', to: '2026-06-30', rateTenthCents: 725, source: 'IR-2025-128' },
  { from: '2026-07-01', to: '2026-12-31', rateTenthCents: 760, source: 'IR-2026-29' },
]
```
* **Exact integer math:** Convert `miles` (`Decimal(8,2)`) to `milesHundredths: bigint` (`× 100`). For each rate period bucket:
  `deductionCents = divRoundHalfUp(Σ(milesHundredths × (roundTrip ? 2n : 1n)) × BigInt(rateTenthCents), 1000n)`
* **Recording provenance:** If `daysBetween(trip.date, nowUtcDate) > 7` or `provenance === 'OWNER_STATED'`, force `recordedAs = 'RECONSTRUCTED'`.
* **Guardrail wiring (`tax-warnings/registry.ts`):** Pass `mileageTrips` for `year` into the guardrail evaluator; `MIXED_MILEAGE_AND_ACTUAL_AUTO` fires whenever a `vehicleLabel` has `> 0` logged miles AND the same year has cash outflows in actual vehicle-cost categories of `Auto & travel`.

---

## 5. API Routes, App Surfaces & MCP Tools

### 5.1 App Surfaces & REST Routes

| Feature | App Surface (with `page.capabilities.ts`) | API Routes |
|---|---|---|
| **Schedule E & Proration** | `/tax-close/[closeId]` (Schedule E tab + Proration drawer/panel) | `GET /api/finance/tax-close/[closeId]/schedule-e`, `GET\|PUT\|DELETE /api/finance/tax-close/[closeId]/proration` (`PUT`/`DELETE` attended) |
| **Fixed Assets** | `/fixed-assets` (linked from `/tax` & sidebar) | `GET\|POST /api/finance/fixed-assets`, `PATCH\|DELETE /api/finance/fixed-assets/[id]`, `POST …/promote`, `POST …/[id]/depreciation`, `POST …/[id]/dispose`, `POST …/convert` (all writes attended) |
| **PITI Escrow** | Debt payment-rule & escrow tabs inside `/financial-statements` / `/tax` | Extend `PUT /api/finance/debts/[debtId]/payment-rule` (`escrowMode`, `scheduledEscrow`, `escrowCategoryId`), `GET\|POST /api/finance/debts/[debtId]/escrow`, `DELETE /api/finance/debts/[debtId]/escrow/[entryId]` (writes attended) |
| **Mileage Log** | `/mileage` (linked from `/tax` & sidebar) | `GET\|POST /api/finance/mileage`, `PATCH\|DELETE /api/finance/mileage/[id]`, `GET /api/finance/mileage/export?year=` (`authedRoute`) |

### 5.2 MCP Tool Additions & Updates (`src/lib/mcp/`)

| Tool | Mode | Flag | Notes |
|---|---|---|---|
| `list_accounts`, `create_account`, `update_account` | Read / Write | Always on | **Bugfix:** serialize `lastImportAt` to ISO string |
| `preview_schedule_e` | Read | `TAX_CLOSE_ENABLED` | Returns per-property Schedule E Lines 3–21, Line 19 detail, Cash vs. Non-Cash breakdown, and active proration summary |
| `preview_overhead_proration` | Read | `PROPERTY_ACCOUNTING_ENABLED` | Simulates any `ProrationMethod` + `timeWeighted` without writing |
| `list_fixed_assets` | Read | `PROPERTY_ACCOUNTING_ENABLED` | Lists assets, basis, posted depreciation, disposal status |
| `preview_depreciation_schedule` | Read | `PROPERTY_ACCOUNTING_ENABLED` | Returns recommended MACRS schedule + `MID_QUARTER_REQUIRED` check |
| `create_fixed_asset` | Owner-stated | `PROPERTY_ACCOUNTING_ENABLED` | Onboarding existing assets from prior Form 4562 only (`provenance: OWNER_STATED`); no promotion/posting |
| `get_escrow_rollforward` | Read | `DEBT_ESCROW_ENABLED` | Per-debt calendar-year escrow opening/activity/closing + mismatch flags |
| `preview_debt_payment_splits` / `propose_debt_payment_splits` | Read / Propose | `LEDGER_SPLITS_ENABLED` | Extended to emit 3-way `PRINCIPAL` / `INTEREST` / `ESCROW` lines when `escrowMode !== 'NONE'` |
| `list_mileage_trips` / `summarize_mileage` | Read | `PROPERTY_ACCOUNTING_ENABLED` | Paginated trips + per-property / per-vehicle IRS rate totals |
| `create_mileage_trip` | Owner-stated | `PROPERTY_ACCOUNTING_ENABLED` | Always stamps `provenance: OWNER_STATED`, `recordedAs: RECONSTRUCTED` |

App-only (explicitly **not** exposed over MCP): saving `OverheadProrationPolicy`, promoting repairs to `FixedAsset`, posting `DepreciationEntry`, recording disposals, converting legacy `BalanceItem`s, mutating `DebtPaymentRule` escrow config, recording escrow adjustments, and downloading binary XLSX/CSV files.

---

## 6. Verification & Release Gates

Every release gate must pass in CI (`pnpm lint`, `pnpm test`, `pnpm validate:sql`, `pnpm run build:capabilities --check`, `pnpm build`, plus disposable-Postgres integration suites):

1. **MCP Serialization Gate (R0):**
   * `finance.test.ts` tests `list_accounts` and `update_account` with non-null `Date` values on `lastImportAt`.
   * `serialization-contract.test.ts` asserts zero raw `Date` instances across all MCP tools.
2. **Schedule E & Proration Invariants (R1):**
   * Property tests (`fast-check` / deterministic fuzz):
     * `Σ(directCash Lines 3–4)` and `Σ(directCash Lines 5–19)` tie to `bridge.buckets.candidate` to the cent.
     * `Σ(line19Detail) === line19Total` per property.
     * Proration `Σ share_i === T` for prime/negative totals, unequal weights, time weighting, and tie-breaking.
   * Golden snapshot test: stored `taxMapVersion: '2025.1'` CloseSnapshot renders **byte-identical** XLSX before and after R1.
   * GMAS 2025 read-only replay: Schedule E preview renders all active properties, itemizes HOA/bank fees/tenant expenses under Line 19, and keeps `Business` (`UNATTRIBUTED`) blocked from Schedule E.
3. **Fixed Assets & Mileage Invariants (R2):**
   * `LAND` produces `0` depreciation across all years; cumulative depreciation never exceeds `costBasis − §179 − bonus`.
   * Mid-quarter trigger fires at `40.01%` Q4 non-real-property basis and stays silent at `40.00%`.
   * Promotion atomically reclassifies source lines; promoting the same `lineKey` twice fails with `409`.
   * Legacy `BalanceItem` conversion verifies NBV agreement; single-source rule prevents double-counting in Balance Sheet & P&L.
   * Mileage rate boundary test: `2026-06-30` → `72.5¢`, `2026-07-01` → `76.0¢`, unsupported year → rejected.
   * `MIXED_MILEAGE_AND_ACTUAL_AUTO` triggers when a `MileageTrip` shares a year with actual auto outflows.
4. **PITI Escrow Invariants (R3):**
   * `principal + interest + escrow === payment` to the cent across anchored windows, odd payments, and Form 1098 true-ups.
   * Replacing or deleting `TransactionSplit` lines cascades deletion of linked `EscrowEntry` rows in disposable Postgres (zero orphans).
   * Balance Sheet 8-bucket attribution (`rollForward + transfers + unclassified + debt + deposits + fixedAssets + escrow + otherItems === Δ`) holds across random fixtures including contributions, disbursements, refunds, and period-crossing payments.
   * ES-R4 anchors: a tied anchor (ledger-at-anchor-date = servicer) emits no warning; a 1-cent drift emits `ESCROW_ANCHOR_MISMATCH` with the signed difference and leaves the equity tie at 0; same-date upsert corrects without duplicating; the period-lock trigger rejects locked-date anchor inserts in disposable Postgres.
5. **Period Lock & Security Gate (R1–R3):**
   * Disposable Postgres suite verifies `docs/sql/period-lock-guard.sql` rejects locked-period mutations on `FixedAsset`, `DepreciationEntry`, `EscrowEntry`, `EscrowBalanceAnchor`, and `MileageTrip`.
   * Owner-isolation tests confirm foreign IDs return `404` across every new API route and MCP tool.
   * `attendedRoute` rejects `Authorization: Bearer ...` and cross-origin requests on all human-only endpoints.
