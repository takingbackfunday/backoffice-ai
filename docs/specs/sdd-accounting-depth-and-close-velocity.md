# SDD: Accounting Depth, Close Velocity & Compliance Suite

**Status:** Phase 1 shipped (2026-12-05 — see [verification and rollout](../archive/accounting-depth-phase-one-verification.md)); rev. 2, 2026-12-04 · **Companion:** [PRD](./prd-accounting-depth-and-close-velocity.md) · **Repo:** `~/backoffice-ai` · **Constraint:** Single-owner (`userId`-scoped), additive DDL (two multi-step backfills in §2.4), pure integer-cent cores, no live bank feeds, no multi-user/multi-entity

This document specifies the data model, pure computation modules, service contracts, API routes, UI surfaces, MCP tools and release gates for PRD Phases 1–3. It extends the existing `tax-close` and `financial-statements` engines. For approvals it reuses the change-set and property-change patterns ([C2 SDD](./sdd-mcp-ledger-change-sets.md), [property reassignment SDD](./sdd-mcp-transaction-property-reassignment.md)) rather than adding parallel machinery.

**Current focus (2026-12-09, owner correction): development/container readiness, not real-data entry.** The owner's 2026 records and documents arrive in about a week; until then no real 2026 import, payee→vendor linking, W-9/TIN capture or debt-statement entry into production is the next task. The build goal for the current tranche is a container that is ready for whatever arrives: intake paths proven on synthetic/edge fixtures, preview-first writes, ambiguous material quarantined into visible worklists, and the owner-facing panels browser-verified. Requirements, schemas and release gates below are unchanged; §6 gains a container-readiness exit for this tranche, and real-data H5/reliance remain post-arrival gates. The Neon credential rotation (§7) still precedes the first real TIN. Track D was pulled into container scope by owner decision 2026-12-09 (supersedes the 2026-12-08 deferral); its prod schema steps and flag enablement still need their own per-step approvals.

---

## 1. Architecture

### 1.1 Constraints from the current code (verified 2026-12-04)

| Area | Current behaviour | Consequence here |
|---|---|---|
| Classification (`financial-statements/classify.ts`) | Precedence: 1 active allocation (any close) → 2 movement match → 3 personal project → 4 `statementRole` → 5 group `taxType` → 6 unclassified. Rule 2 overrides the category. | Rule numbers stay stable; split expansion is preprocessing (§3.9). A false movement match removes income, so batch matching excludes P&L-typed legs (§3.2). |
| Tax-close report (`tax-close/report.ts`) | Every in-scope row without an allocation set is unresolved. Final approval accepts candidate lines on any `type: 'PROPERTY'` workspace, and blocks whenever any `REFUNDABLE_DEPOSIT` line exists. | `Business`/`Personal` are property-typed and would pass attribution, and the deposit block makes final approval unreachable for the pilot. Both checks change (§3.1, §3.4). |
| `AllocationSet` | Versioned per transaction; `@@unique([userId, idempotencyKey])` per set; revision = the active set's version. | One key can't cover a batch, so a batch record is needed (§2.1). Deactivating a set without a successor would collide on `@@unique([closeId, transactionId, version])`, so reverts must create new versions (§3.2). |
| Movement matches | 100 exact pairs are already saved for 2025. The statements loader ignores any leg matched more than once across closes. | Batch confirm excludes legs matched in another close. |
| Statement snapshots | Payload `version: '2026.1'`; PDF and XLSX render stored payloads only. | New payload fields need a version bump and version-aware renderers (§3.8). |
| Statements loader (`load.ts`) | `ROW_CAP` 20,000 per period, `FETCH_CAP` 40,000. `today` feeds `STALE_AS_OF`, so the full payload hash changes with the calendar. | Drift detection compares input digests, not payload hashes (§3.7). |
| Bills (`mcp/obligations-data.ts`) | `Bill.workOrderId` is required. Ownership is checked via `billOwnerWhere = { workOrder: { userId, workspace: { userId } }, vendor: { userId } }`. `list_bills` output has non-null `workOrderId`/`projectId`. | Direct bills need a new ownership predicate and output schema (§3.11). |
| Editability (`mcp/finance-scope.ts`) | `editableTransactionWhere` excludes rows with any invoice payment, suggestion or bill. | Bill-linked rows can't be re-attributed through change sets; they go to the exception list (§3.1). |
| Receipts (`api/receipts/upload`) | Image data URIs only, with OpenRouter vision extraction (`extractReceiptDataFromImage`). `ocr/mistral.ts` has no production callers. There is no `Receipt.source` and no receipt job type. | PDF and HTML receipts need new paths (§3.12). |
| Background jobs | `enqueueJob` drains in-process immediately (best effort); a GitHub Actions cron drains every 10 minutes. `JobType` = rules-agent, invoice-matching, receipt-matching. | Adds an `inbound-receipt` job type; latency targets account for the cron. |
| Writers of `Transaction` | App routes (transactions, import, rules apply over **all dates**, payee category cascade, reset-categories, bulk delete), MCP `create/update_transaction`, change sets and property changes. Cascades from project/category deletes (`SetNull`) and account deletes (`Cascade`). | The period lock is enforced in the database, not per route (§3.7). |
| Aggregation by category/project | 28 non-test modules call `transaction.findMany`. Raw SQL in `api/pivot/route.ts` and `studio-kpis.ts`; `groupBy` in agent tools; MCP `summarize`/`list` filter by `categoryId`. | Splits need one shared ledger-line view used everywhere (§3.9). |
| Attended routes | `taxCloseRoute` and `statementsRoute` implement `attended` (cookie session, no bearer, same origin); `authedRoute` doesn't. | Extract a shared `attendedRoute` helper (§4). |
| Uploads | The UploadThing `vendorDocument` router requires a Clerk session, and files return public `ufsUrl`s. | W-9s and inbound originals need private storage (§7). |

### 1.2 Layering

```text
  Prisma (Neon) ──► thin owner-scoped loader ──► pure core (integer Cents, zero I/O)
                                                        │
                         ┌──────────────────────────────┼──────────────────────────────┐
                         ▼                              ▼                              ▼
               Next.js App Routes              MCP Tools (typed:               PDF / XLSX / CSV
               (authedRoute / attendedRoute)   read · propose · owner-stated)  (stored snapshots)

  Postgres guards: period-lock triggers + "LedgerLine" view (docs/sql, applied after db push)
```

### 1.3 Module layout

```text
src/lib/
  workspaces/
    accounting-role.ts       # NEW (P1): role predicates shared by tax close, statements, guardrails, proration
  attribution/               # NEW (P1)
    suggest.ts               # pure: memo/address tokens, payee+amount recurrence, payee history → proposals
    service.ts               # batch intents on the C2 change-set store (payload v2, grouped by target)
  tax-close/
    bulk-allocate.ts         # NEW (P1): pure derivation, exception partitioning, batch fingerprint
    service.ts               # EXTENDED: allocation/movement batch propose/apply/discard/revert; staleness
    report.ts                # EXTENDED: role-aware attribution, deposit substantiation, non-cash schedule
    proration.ts             # NEW (P3): pure largest-remainder proration
  deposits/                  # NEW (P1)
    rollforward.ts           # pure: per-lease roll-forward, cash cross-check, advance-rent checks
    service.ts               # event CRUD (app-only writes), lease/depositRef validation
  tax-warnings/              # NEW (P1)
    registry.ts              # pure: one registry; absorbs the classify.ts warnings (codes unchanged)
    rules.ts                 # pure: rule implementations (§3.6)
  period-locks/              # NEW (P1)
    guard.ts                 # assertDatesUnlocked(): friendly errors + import filtering
    drift.ts                 # pure: input-digest comparison against frozen snapshots
    service.ts               # lock / advance / attended unlock; append-only events
  financial-statements/
    non-cash.ts              # NEW (P1): NonCashItem registry for the P&L, balance sheet and cash flow
    comparative-pnl.ts       # NEW (P1): per-column partition + alignment
    cash-flow.ts             # NEW (P3)
    classify.ts              # EXTENDED (P2): consumes ledger lines; ClassifiedLine.splitId
    balance-sheet.ts         # EXTENDED: deposit liability from roll-forward; non-cash attribution; fixed assets
    load.ts / service.ts / render-pdf.tsx / render-xlsx.ts   # EXTENDED: comparatives, notes, versioned payloads
  ledger/                    # NEW (P2)
    ledger-lines.ts          # loadLedgerLines(): unsplit rows ∪ split lines — the only aggregation input
    splits.ts                # pure validation + service (CAS on Transaction.splitRevision)
  debts/
    payment-splits.ts        # NEW (P2): pure, statement-driven principal/interest derivation
  bills/
    service.ts               # NEW (P2): direct bills, ownership predicate
  inbound-receipts/          # NEW (P2)
    webhook.ts               # Svix verification, routing, dedupe, InboundEmail row
    process.ts               # job: fetch content/attachments, extract, Receipt/draft Bill, suggestions
  tax-1099/                  # NEW (P2)
    thresholds.ts            # versioned thresholds by tax year
    compute.ts               # pure: candidates, payment-method exclusion, vendor statuses
    export-csv.ts
  fixed-assets/              # NEW (P3)
    depreciation.ts          # pure: recommended schedule (method × convention × recovery), elections
    service.ts               # assets, legacy conversion, promotion, posting, disposal (app-only)
  mileage/                   # NEW (P3)
    rates.ts                 # versioned IRS business rates by effective date (code, cited)
    compute.ts / service.ts
  crypto/
    secret-box.ts            # GENERALIZED: seal(purpose, plaintext) / open(purpose, sealed);
                             # bank-import/secret-box.ts re-exports purpose 'bank-import'
docs/sql/
  period-lock-guard.sql      # NEW (P1)
  ledger-line-view.sql       # NEW (P2)
```

---

## 2. Data model

All changes are additive except the two multi-step backfills in §2.4. Run `pnpm db:push` only after explicit owner confirmation per phase. Apply `docs/sql` scripts (triggers, views) after `db push`, in CI's throwaway database as well as production.

### 2.1 Phase 1

```prisma
enum WorkspaceAccountingRole {
  STANDARD         // a real property or client; may carry candidate Schedule E/C lines
  SHARED_OVERHEAD  // genuinely shared costs; a separate handoff unit unless prorated (R10.3)
  PERSONAL         // owner equity; never a Schedule E unit
  UNATTRIBUTED     // catch-all awaiting attribution; never a Schedule E unit
}

model Workspace {
  // ... existing fields
  accountingRole WorkspaceAccountingRole @default(STANDARD)
}
```

**Role backfill:** workspaces with `isDefault: true` (onboarding's "Business Overhead") become `SHARED_OVERHEAD`. Everything else stays `STANDARD` until the owner changes it. The Phase 1 setup step asks GMAS to set `Business` → `UNATTRIBUTED`, `Personal` → `PERSONAL` and `Property Overhead` → `SHARED_OVERHEAD`.

```prisma
enum AllocationBatchState {
  PENDING
  APPLIED
  DISCARDED
  REVERTED
}

// Review/audit record for allocation and movement batches. No relation to live
// rows, so the audit survives later edits (C2 rule).
model AllocationBatch {
  id               String               @id @default(uuid()) @db.Uuid
  userId           String
  closeId          String
  kind             String               // ALLOCATION | MOVEMENT
  requestId        String               @db.Uuid   // caller idempotency key (C2 semantics)
  requestHash      String
  payloadVersion   Int
  reviewVersion    String               // digest of id + payload, rendered on the review page
  payload          Json                 // immutable rows + fingerprints + derived lines/pairs + exceptions
  selectedCount    Int
  exceptionCount   Int
  state            AllocationBatchState @default(PENDING)
  createdAt        DateTime             @default(now())
  expiresAt        DateTime             // 30 minutes, as C2
  purgeAt          DateTime
  resolvedAt       DateTime?
  resolvedByUserId String?
  revertedAt       DateTime?

  @@unique([userId, requestId])
  @@index([closeId, createdAt])
  @@index([purgeAt, id])
}

// AllocationSet additions
//   batchId            String? @db.Uuid   // set when created by an applied batch
//   derivedCategoryId  String?            // category the treatment was derived from
//   derivedWorkspaceId String?            // project the property was derived from

model PeriodLock {
  id                String   @id @default(cuid())
  userId            String   @unique
  lockedThroughDate DateTime @db.Date
  reason            String
  source            String   // SETTINGS | TAX_CLOSE_APPROVAL | STATEMENT_ISSUE
  sourceId          String?  // closeId or setId
  updatedAt         DateTime @updatedAt
}

model PeriodLockEvent {        // append-only; no relation, so history survives
  id           String    @id @default(cuid())
  userId       String
  action       String    // LOCK | ADVANCE | MOVE_BACK | UNLOCK
  previousDate DateTime? @db.Date
  newDate      DateTime? @db.Date
  reason       String
  source       String
  createdAt    DateTime  @default(now())

  @@index([userId, createdAt])
}

enum SecurityDepositEventKind {
  OPENING_BALANCE     // held when tracking starts; evidence required
  HELD                // received; links to the cash row
  RETURNED            // refunded; links to the cash row
  RETAINED_AS_INCOME  // kept under the lease terms; non-cash income
  APPLIED_TO_RENT     // refundable deposit later applied to rent owed; non-cash income
  TRANSFERRED_OUT     // moved to a renewal/replacement lease
  TRANSFERRED_IN
}

model SecurityDepositEvent {
  id            String                   @id @default(cuid())
  userId        String
  leaseId       String
  lease         Lease                    @relation(fields: [leaseId], references: [id], onDelete: Restrict)
  workspaceId   String                   @map("projectId")  // lease → unit → property; validated on write
  kind          SecurityDepositEventKind
  date          DateTime                 @db.Date
  amount        Decimal                  @db.Decimal(12, 2) // positive magnitude; sign from kind
  transactionId String?
  transaction   Transaction?             @relation(fields: [transactionId], references: [id], onDelete: Restrict)
  pairedEventId String?                  @unique            // TRANSFERRED_OUT ↔ TRANSFERRED_IN
  evidence      String?
  createdAt     DateTime                 @default(now())
  updatedAt     DateTime                 @updatedAt

  @@index([userId, leaseId, date])
  @@index([transactionId])
}

// FinancialStatementSet addition
//   varianceNotes Json @default("[]")   // [{ lineKey, column, text, byUserId, at }]
```

`onDelete: Restrict` on `SecurityDepositEvent` deliberately blocks deleting a lease or bank row that substantiates deposit history. The service explains the block instead of surfacing a raw FK error.

### 2.2 Phase 2

```prisma
model TransactionSplit {
  id            String      @id @default(cuid())
  transactionId String
  transaction   Transaction @relation(fields: [transactionId], references: [id], onDelete: Cascade)
  userId        String
  sortOrder     Int         @default(0)
  amount        Decimal     @db.Decimal(12, 2)  // signed; mixed signs allowed; Σ = transaction.amount
  categoryId    String?
  category      Category?   @relation(fields: [categoryId], references: [id], onDelete: Restrict)
  workspaceId   String?     @map("projectId")
  workspace     Workspace?  @relation(fields: [workspaceId], references: [id], onDelete: Restrict)
  debtId        String?                          // principal line → Debt
  debt          Debt?       @relation(fields: [debtId], references: [id], onDelete: SetNull)
  notes         String?
  createdAt     DateTime    @default(now())
  updatedAt     DateTime    @updatedAt

  @@index([transactionId])
  @@index([userId, workspaceId])
  @@index([userId, categoryId])
}

// Transaction additions
//   splitRevision Int @default(0)            // CAS token for split edits
//   splits        TransactionSplit[]
// AllocationSet addition
//   sourceSplitRevision Int?                 // Transaction.splitRevision at derivation
// AllocationLine addition
//   splitId String?                          // the split line this portion allocates

model DebtPaymentRule {
  id                  String   @id @default(cuid())
  userId              String
  debtId              String   @unique
  debt                Debt     @relation(fields: [debtId], references: [id], onDelete: Cascade)
  matchAccountId      String?
  matchPayeeId        String?
  matchDescription    String?                    // case-insensitive substring; ≥ 1 matcher required
  scheduledPayment    Decimal  @db.Decimal(14, 2)
  principalCategoryId String                     // category with role LOAN_PRINCIPAL
  interestCategoryId  String                     // Mortgage/Other interest group
  workspaceId         String?  @map("projectId")
  isActive            Boolean  @default(true)
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt

  @@index([userId])
}

// Debt addition
//   interest1098 Json @default("[]")          // [{ taxYear, interestCents, evidence }], owner-entered

enum BillSource {
  WORK_ORDER
  MANUAL
  EMAIL
}

model Bill {
  id          String     @id @default(cuid())
  userId      String                                  // §2.4: nullable → backfill → required
  workOrderId String?                                 // RELAXED: null for direct bills
  workOrder   WorkOrder? @relation(fields: [workOrderId], references: [id], onDelete: Cascade)
  workspaceId String?    @map("projectId")            // required by the service when workOrderId is null
  workspace   Workspace? @relation(fields: [workspaceId], references: [id], onDelete: Restrict)
  source      BillSource @default(WORK_ORDER)
  // ... existing fields unchanged (vendorId, billNumber, amount, issueDate, dueDate, status, fileUrl, transactionId, …)

  @@index([userId, status])
  @@index([workspaceId])
}

model InboundReceiptAlias {
  id                 String    @id @default(cuid())
  userId             String    @unique
  tokenHash          String    @unique  // SHA-256 of the token; the lookup key
  tokenCipher        String             // seal('inbound-alias', token), so the app can redisplay the address
  previousTokenHash  String?   @unique  // still accepted until previousValidUntil after a rotation
  previousValidUntil DateTime?
  enabled            Boolean   @default(true)
  lastUsedAt         DateTime?
  createdAt          DateTime  @default(now())
  updatedAt          DateTime  @updatedAt
}

enum InboundEmailStatus {
  RECEIVED
  PROCESSING
  DONE
  IGNORED
  FAILED
}

enum SenderTrust {
  OWNER_VERIFIED
  UNVERIFIED
}

model InboundEmail {
  id              String             @id @default(cuid())
  userId          String
  providerEmailId String             @unique  // Resend email_id; dedupes webhook retries
  receivedAt      DateTime
  fromAddress     String
  subject         String?                      // truncated to 200 chars
  senderTrust     SenderTrust
  status          InboundEmailStatus @default(RECEIVED)
  ignoredReason   String?
  attachmentCount Int                @default(0)
  receiptCount    Int                @default(0)
  lastError       String?
  receipts        Receipt[]
  createdAt       DateTime           @default(now())
  updatedAt       DateTime           @updatedAt

  @@index([userId, receivedAt])
}

enum ReceiptSource {
  UPLOAD
  EMAIL
  CAPTURE
}
// Receipt additions
//   source          ReceiptSource @default(UPLOAD)
//   inboundEmailId  String?  (+ relation to InboundEmail, onDelete: SetNull)
//   originalFileKey String?  // private storage key for the original PDF/image; never a public URL

enum VendorTaxClassification {
  INDIVIDUAL_SOLE_PROP
  LLC_SINGLE_MEMBER
  LLC_PARTNERSHIP
  LLC_S_CORP
  LLC_C_CORP
  PARTNERSHIP
  S_CORP
  C_CORP
  TAX_EXEMPT
  GOVERNMENT
  UNKNOWN
}
// Vendor additions
//   taxClassification VendorTaxClassification @default(UNKNOWN)
//   isAttorney        Boolean @default(false)    // listed regardless of corporate status
//   is1099Trackable   Boolean @default(true)
//   mailingAddress    String?
//   taxIdCipher       String?                    // seal('vendor-tin', tin); replaces plaintext taxId (§2.4)
//   payees            Payee[]
// Payee addition
//   vendorId String?  (+ relation to Vendor, onDelete: SetNull)
```

### 2.3 Phase 3

```prisma
// StatementRole addition (additive enum value)
//   ASSET_SALE_PROCEEDS   // investing inflow from a disposal

enum FixedAssetClass {
  LAND                            // never depreciated
  RESIDENTIAL_RENTAL_BUILDING     // 27.5-yr SL, mid-month — includes structural improvements (roof, HVAC, windows)
  NONRESIDENTIAL_BUILDING         // 39-yr SL, mid-month — includes structural improvements
  QUALIFIED_IMPROVEMENT_PROPERTY  // 15-yr SL — interior improvements to NONRESIDENTIAL buildings only
  LAND_IMPROVEMENT                // 15-yr 150DB — fences, driveways, landscaping, sidewalks
  RENTAL_PERSONAL_PROPERTY        // 5-yr 200DB — appliances, carpet, furniture used in residential rentals
  VEHICLE                         // 5-yr 200DB; listed property; interacts with the mileage method
  OFFICE_EQUIPMENT                // 5-yr 200DB — computers, office equipment
  OFFICE_FURNITURE                // 7-yr 200DB
  OTHER                           // method and recovery period supplied by the owner/preparer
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
  costBasis                    Decimal                @db.Decimal(14, 2)  // land is its own LAND asset; no landBasis field
  bonusPct                     Int                    @default(0)         // 0–100, from the preparer / Form 4562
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

model FixedAssetSource {        // promoted ledger lines; each line funds at most one asset
  id            String     @id @default(cuid())
  fixedAssetId  String
  fixedAsset    FixedAsset @relation(fields: [fixedAssetId], references: [id], onDelete: Cascade)
  userId        String
  lineKey       String     @unique // transactionId, or `${transactionId}:${splitId}` (nullable pairs can't be unique)
  transactionId String
  splitId       String?
  amount        Decimal    @db.Decimal(14, 2)  // positive; ≤ |line amount|

  @@index([transactionId])
}

model DepreciationEntry {
  id           String     @id @default(cuid())
  fixedAssetId String
  fixedAsset   FixedAsset @relation(fields: [fixedAssetId], references: [id], onDelete: Cascade)
  userId       String
  month        String                         // 'YYYY-MM'; months can't overlap by construction
  amount       Decimal    @db.Decimal(14, 2)  // positive magnitude
  basis        String                         // RECOMMENDED | PREPARER
  postedAt     DateTime   @default(now())

  @@unique([fixedAssetId, month])
  @@index([userId, month])
}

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
  taxCloseId         String          @unique       // tax close only in v1
  revision           Int             @default(1)   // bumped on every save; pinned in snapshots
  method             ProrationMethod
  targetWorkspaceIds String[]                       // STANDARD property workspaces only (service-checked)
  customWeights      Json?                          // Record<workspaceId, positive integer>
  timeWeighted       Boolean         @default(true) // weight × days owned in the tax year
  updatedByUserId    String
  createdAt          DateTime        @default(now())
  updatedAt          DateTime        @updatedAt

  @@index([userId])
}

model MileageTrip {
  id           String   @id @default(cuid())
  userId       String
  workspaceId  String?  @map("projectId")
  date         DateTime @db.Date
  origin       String
  destination  String
  purpose      String
  miles        Decimal  @db.Decimal(8, 2)  // one-way; doubled when roundTrip
  roundTrip    Boolean  @default(false)
  vehicleLabel String                      // required: method rules are per vehicle
  recordedAs   String                      // CONTEMPORANEOUS | RECONSTRUCTED
  provenance   String                      // APP | OWNER_STATED
  notes        String?
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  @@index([userId, date])
  @@index([workspaceId])
}
```

### 2.4 Migrations that need more than one push

1. **`Bill.userId`:**
   1. Push the column as nullable.
   2. Backfill: `UPDATE "Bill" b SET "userId" = w."userId" FROM "WorkOrder" w WHERE b."workOrderId" = w.id`.
   3. Verify there are no nulls, then push the column as required.
2. **`Vendor.taxIdCipher`:**
   1. Push the column.
   2. Seal existing `taxId` values in a script.
   3. Stop reading `taxId`.
   4. Clear `taxId` in a later, separately confirmed data step.
   5. Drop the column one release after that.
3. **`docs/sql/*.sql`** (lock triggers, ledger-line view) is re-applied after every `db push`.

### 2.5 Deferred: escrow (R6.3)

This is kept for when a user with escrowed mortgages appears. Corrections to rev. 1:

- `EscrowEntry.sourceSplitId` must be a real FK to `TransactionSplit` with `onDelete: Cascade`; otherwise PUT-replacing splits orphans the entries.
- Add `INITIAL_FUNDING` and `REFUND` kinds.
- The `ESCROW` statement role is signed: contributions negative, refunds positive.
- Escrow disbursements are non-cash expenses registered in `non-cash.ts`, with an escrow term added to the equity attribution (§3.5).

---

## 3. Core engines and invariants

### 3.1 Workspace roles and attribution (R1.1, R1.2)

**Role predicates** (`workspaces/accounting-role.ts`) are the only place these decisions are made:

- `isScheduleUnit(ws)` = `ws.type === 'PROPERTY' && ws.accountingRole === 'STANDARD'`
- `isSharedOverhead(ws)`
- `isPersonal(ws)`
- `needsAttribution(ws)` — `UNATTRIBUTED`, or no workspace at all

**Consumers:**

- **Tax-close final review** (`loadFinalReview`): candidate lines must be on an `isScheduleUnit` workspace, or on a `SHARED_OVERHEAD` workspace (reported as the "Shared overhead — preparer allocates" unit). Lines on `UNATTRIBUTED` or `PERSONAL` workspaces produce a blocker naming the count and dollars.
- **Statements loader:** `properties` includes `isScheduleUnit` workspaces only, so `FIXED_ASSET_MISSING` stops firing on catch-alls. The set's `personalWorkspaceIds` defaults to the `PERSONAL` workspaces; the owner still confirms the scope.
- Bulk allocation exceptions (§3.2), guardrails (§3.6) and proration targets (§3.17).

**Attribution suggestions** (`attribution/suggest.ts`, pure). Inputs:

- Rows on `needsAttribution` workspaces, plus rows on a `STANDARD` workspace whose memo names a different property.
- `STANDARD` properties with their name and address tokens (street number + street name from `PropertyProfile.address`).
- Attributed history.

Signals, strongest first:

| Signal | Example | Confidence |
|---|---|---|
| Street number + street name in the memo | "1980 Mason vacant lot" → Mason Ln; "3526 rock bluff" → Rockbluff | HIGH |
| Property name token | "Hunnicut Heater Ignit…" → Hunnicut | HIGH |
| Same payee and amount (±1%) previously attributed to one property | County tax bill −$4,594.90 (Jan) vs −$4,596.85 (Dec) | MEDIUM |
| Payee's dominant property (≥ 80% of its attributed rows, ≥ 3 rows) | A lawn-care payee | MEDIUM |
| None | Amazon supplies | — (stays in the exception list) |

Output per row is `{ transactionId, targetWorkspaceId, confidence, evidence: string[] }`. Ties between properties produce no suggestion. Nothing is written.

**Apply** reuses the C2 change-set store with `payloadVersion: 2` (grouped by target):

- Up to 200 rows and 256 KiB per proposal; project-only patches.
- The same fingerprint/CAS/apply semantics as C2: `updatedAt`, amount, date, description and the before tuple; `editableTransactionWhere`; Serializable with P2034 retry.
- Browser-session approval only, and never invoice matching.
- Bill- or invoice-linked rows are returned as exceptions to edit in the app.

This extension must pass the C2 release review again before it's enabled.

### 3.2 Bulk allocation and movement batches (R1.3, R1.5)

**Derivation** (`bulk-allocate.ts`, pure), for each in-scope row with no active allocation in this close:

| Row | Derived treatment | Property |
|---|---|---|
| Category role `TRANSFER`, `CARD_PAYMENT`, `OWNER_DRAW`, `OWNER_CONTRIBUTION`, `LOAN_PROCEEDS`, `LOAN_PRINCIPAL` or `CAPITAL_PURCHASE`, or a `non_deductible` group | `excluded` | not required |
| Category role `DEPOSIT_HELD` / `DEPOSIT_RETURNED` | `refundable_deposit` with `depositRef = lease:<id>` from a linked deposit event (§3.4) | the lease's property |
| Income group (rent categories) | `rent_income` | the row's workspace if `isScheduleUnit` |
| Expense group | `expense` | the row's workspace if `isScheduleUnit` or `SHARED_OVERHEAD` |
| Uncategorized or legacy label | — | exception |

Sign rules: inflows on expense categories (refunds, e.g. Home Depot returns) and outflows on rent categories (rent refunds) are eligible, but grouped separately as **offsets** in the preview. `filingOwner` comes from the close, or from a per-property owner map entered in the preview.

**Exceptions** are never in the approvable set:

- Rent or expense rows on a workspace that `needsAttribution` or is `PERSONAL`.
- Deposit rows without a lease link.
- Any guardrail hit on the row (§3.6: `RENT_IN_DEPOSIT`, `NET_RENT_RECEIPT`, `INTEREST_AS_RENT`, …).
- Matched-movement legs and unmatched remainders.
- Rows that already have an active allocation (unless re-deriving stale ones).
- In Phase 2, split rows whose lines disagree with the derivation.

**Propose:** `proposeAllocationBatch(userId, closeId, selection, ownerMap, requestId)` stores an `AllocationBatch` and writes nothing else. The batch holds:

- Immutable rows: `[transactionId, accountId, date, amountCents, updatedAt, categoryId, workspaceId, activeVersion]`.
- The derived lines and exception reasons.
- `reviewVersion = sha256(id ‖ canonical payload)`.

The summary groups rows by treatment × property × category, with counts, cents and three examples per group.

**Apply** (attended app route only; Serializable; up to 3 attempts on P2034/40001/40P01):

1. Load the owned batch and verify it is `PENDING`, unexpired, and that `reviewVersion` matches the digest rendered on the review page.
2. Re-read every row and compare its fingerprint. Any mismatch → 409, nothing written; the batch stays pending and shows as stale.
3. For each row, create `AllocationSet` version `active + 1` with `batchId`, `derivedCategoryId`, `derivedWorkspaceId` and `idempotencyKey = ${requestId}:${transactionId}` (keeping the existing per-set unique key meaningful), then supersede the prior active set.
4. Mark the batch `APPLIED`, recording the server-side actor and time. A replay with the same `requestId` returns the summary.

**Revert** (attended): for each set created by the batch that is still active, create version `+1` restoring the predecessor's lines. If there was no predecessor, use a single `unresolved` line for the full amount. Never deactivate a set without a successor, because that causes a version collision. The batch moves to `REVERTED`.

**Staleness:** an active set is stale when `derivedCategoryId` or `derivedWorkspaceId` no longer matches the row, or (Phase 2) when `sourceSplitRevision` ≠ `splitRevision`. The tax close then lists it as unresolved with reason `allocation derived from a category/project that changed`. The statements loader ignores it (falling through to rule 2+) and adds a note.

**Movement batches** (`kind: MOVEMENT`) wrap `proposeCloseMovements`. The default selection excludes:

- Pairs where either leg has an income/expense-typed category, because rule 2 would remove it from the P&L.
- Refund-label conflicts.
- Legs already matched in any other close.

Apply is atomic over the approved subset, with the same fingerprint check. A leg claimed since the proposal → 409.

### 3.3 Batch statement roles (R1.4)

`previewRoleBatch(userId, setId)` runs the existing `suggestStatementRoles`, then re-runs classification with each role applied to show its projected effects:

- **`LOAN_PRINCIPAL`:** rows matching `/\blease\b/i` (a lease, not debt), and the projected debt attribution component when no `Debt` balances exist.
- **`TRANSFER` / `CARD_PAYMENT`:** the projected `TRANSFER_RESIDUAL`.
- **`DEPOSIT_HELD` / `DEPOSIT_RETURNED`:** the projected `DEPOSIT_MISMATCH`, plus `RENT_IN_DEPOSIT` and `DEPOSIT_EQUALS_RENT_MULTIPLE` hits.
- The count of affected rows in locked periods (§3.7).

Apply goes through the attended route `POST /api/categories/statement-roles/apply` with `[{ categoryId, statementRole, expectedUpdatedAt }]`. It runs as one transaction, with CAS on each category's `updatedAt`. The MCP per-category `update_category` contract is unchanged.

### 3.4 Security deposits (R2.1)

**Roll-forward** (pure, per lease):

`closing = opening + HELD − RETURNED − RETAINED_AS_INCOME − APPLIED_TO_RENT + TRANSFERRED_IN − TRANSFERRED_OUT`

Transfers pair a lease with its `replacesLeaseId` successor through `pairedEventId`.

**One source of truth:**

- **Tax close:** a refundable-deposit `AllocationLine.depositRef` must be `lease:<leaseId>`, for an owned lease on the line's property.
- **Balance sheet:** `Dep(t)` per lease is the roll-forward closing at `t` when the lease has any events; otherwise `Lease.securityDeposit` for active leases. The two are never mixed within one lease.
- **Cash cross-check:** for each lease and period, Σ `HELD` events linked to cash rows must equal Σ refundable-deposit inflow lines with that `depositRef` (tax close) / `DEPOSIT_HELD` bucket lines for those rows (statements). The same applies to `RETURNED`. Differences raise `DEPOSIT_UNSUBSTANTIATED` (tax-close blocker) or `DEPOSIT_MISMATCH` (statements warning).

**Final approval** replaces "any refundable-deposit line blocks" with this rule: every refundable-deposit line has a lease `depositRef` and a matching linked event, and no lease has an unexplained roll-forward difference for the year.

**Non-cash income:** `RETAINED_AS_INCOME` and `APPLIED_TO_RENT` events dated in the period are `NonCashItem`s (§3.5). They appear as:

- Rent income per property in the tax close's **non-cash adjustments schedule**. The bank-to-tax bridge is unchanged and still ties to the ledger. The workbook adds the tab only when the stored snapshot has the field, so old snapshots render unchanged.
- A P&L revenue line in the statements: "Forfeited / applied security deposits".

**Advance rent:** a `HELD` event raises `ADVANCE_RENT_AS_DEPOSIT` (a warning the owner confirms) when its amount equals k × the lease's monthly rent (k ∈ {1, 2}), or when its cash row's memo names a month. Amounts the lease designates as last month's rent (`PropertyProfile.requireLastMonth`) are rent income when received.

**Writes** are app-only, because deposit vs. income is a human-only decision. MCP reads via `get_deposit_rollforward`.

### 3.5 Non-cash items and the equity tie

`financial-statements/non-cash.ts` defines the only non-cash items the statements may contain. Each has a P&L effect and a balance-sheet effect:

| Item | Net income | Balance sheet | Cash flow (§3.14) | Phase |
|---|---|---|---|---|
| Depreciation (`BalanceItem` Δ or `DepreciationEntry` Σ) | −D | accumulated depreciation +D | add back | existing / 3 |
| Deposit income (retained / applied) | +R | deposits held −R | subtract (operating) | 1 |
| Disposal gain or loss | +G | cost −K and accumulated depreciation −A removed; proceeds in cash | subtract G (operating); proceeds in investing | 3 |
| Escrow disbursement | −E | escrow asset −E | add back | deferred |

The attribution components still sum to Δ exactly (property-tested). Two components change:

- **deposits** = `DEP_HELD + DEP_RETURNED − ΔDepositsHeld − R`
- **fixedAssets** = `Δ(cost + improvements) + A_removed + CAPITAL_PURCHASE + ASSET_SALE_PROCEEDS − G`. The current period's depreciation still cancels under the single-source rule.

When R6.3 ships it adds an escrow component; the other components are unchanged.

### 3.6 Guardrails (R3.1)

`tax-warnings/registry.ts` exposes `evaluateWarnings(input) → { code, severity: 'warning' | 'info', transactionIds[], totalCents, message, deepLink }[]`. The existing statement codes (`INTEREST_AS_RENT`, `CAPITAL_CANDIDATE`, `PERSONAL_PROJECT_PL`, `MATCHED_MOVEMENT_ON_PL`) move into the registry unchanged, so the statements, the tax close and MCP all report the same findings. Rules check structure (groups, roles, project roles) before memo text.

| Code | Detection | Guidance |
|---|---|---|
| `STANDARD_MILEAGE_CASH_ROW` | Any ledger outflow in a category named like `/standard\s*(mileage\|rate)/i`, or in the category the owner designates as standard mileage | Standard mileage is computed from logged miles and is never paid. Move fuel and rental cars to actual vehicle costs or travel, and log trips. |
| `MIXED_MILEAGE_AND_ACTUAL_AUTO` | In the same tax year and for the same vehicle: trips or standard-mileage rows **and** outflows in vehicle-cost categories of the **Auto & travel** group (insurance, fuel, repairs, lease) | One method per vehicle per year; parking and tolls are allowed with either. Keyed on the group, because the pilot's "Gas" category holds Atmos Energy utility bills. |
| `LEASE_IN_LOAN_PRINCIPAL` | Rows in a category with role `LOAN_PRINCIPAL` **or** a pending `LOAN_PRINCIPAL` suggestion, with memo `/\blease\b/i` | A lease isn't debt. Under standard mileage, lease payments aren't separately deductible; under actual expenses, the business-use share is. |
| `INTEREST_AS_RENT` | Existing rule | Bank interest belongs in interest income. |
| `DEPOSIT_IN_RENT` | Rent-category inflow with memo `/security\s*deposit\|sec\.?\s*dep/i` | Refundable deposits are liabilities. (The bank wording "DEPOSITO" doesn't match.) |
| `RENT_IN_DEPOSIT` | Inflow in a deposit-role or deposit-named category whose memo mentions rent or a month name | Split the rent (income when received) from the refundable deposit. |
| `DEPOSIT_EQUALS_RENT_MULTIPLE` | Deposit-held inflow = k × monthly rent (k ∈ {1, 2, 3}), using the lease rent or else the property's most common rent receipt | May be first/last month's rent; advance rent is income when received. |
| `NET_RENT_RECEIPT` | Rent inflow whose memo shows a deduction: `/\bminus\b\|\bless\b\|deduct\|(^\|\s)-\s?\$?\d/i` | Report gross rent and the tenant-paid expense separately (split). |
| `PROPERTY_TAX_UNATTRIBUTED` | Property-tax outflow on a workspace that isn't `isScheduleUnit`, at any amount | Attribute each bill to its property; attribution suggestions use amount recurrence. |
| `PROPERTY_TAX_TIMING` (info) | The same property, or the same payee and amount (±1%), pays property tax twice in one calendar year | Normal on a cash basis; noted for the preparer and in year-over-year comparisons. |
| `CAPITAL_CANDIDATE` | Existing rule | The owner decides repair vs. improvement. |

The pilot replay expectations are in §6, gate 7.

### 3.7 Period lock and drift (R4.1, R4.2)

**Database guard** (`docs/sql/period-lock-guard.sql`): `BEFORE INSERT OR UPDATE OR DELETE` row triggers resolve the owner and the affected date(s). They raise `PERIOD_LOCKED:<date>` (SQLSTATE `P0001`) when any affected date is on or before the owner's `lockedThroughDate`.

| Table | Owner / date resolution | Allowed in a locked period |
|---|---|---|
| `Transaction` | `Account.userId`; `OLD.date` and `NEW.date` | updates touching only `notes`, `tags` and `updatedAt` |
| `TransactionSplit`, `AllocationSet`/`AllocationLine`, `FixedAssetSource` | the parent transaction's date | — |
| `MovementMatch` | both legs' dates | — |
| `StatementPeriod`, `StatementLine`, `TimingItem` | the period's month-end | — |
| `SecurityDepositEvent`, `MileageTrip`, `AccountBalanceAnchor`, `DebtBalance`, `BalanceItem` | the row's `date` | — |
| `DepreciationEntry` | the last day of `month` | — |

Postgres fires row triggers on the referencing table for changes made by referential actions too. That means account deletes (`Cascade`), project and category deletes (`SetNull`) and import rollbacks are covered without touching each route. The service maps the error to `409 PERIOD_LOCKED`.

**Service guard:** `assertDatesUnlocked` gives friendlier errors before the database does, and powers **skip-and-report** imports:

- CSV, Excel, PDF and bank-import paths drop rows dated on or before the lock before inserting, and return `lockedRows: { count, firstDate, lastDate }`. The UI warns these rows may be missing from the closed books and links to the unlock flow.
- `/api/rules/apply` and the rules agent skip locked rows and report how many they skipped.

**Global changes** that can't be row-locked (statement role, group tax type, category merge/delete, payee default-category cascades) show "affects N rows in locked periods" and require confirmation.

**Drift detection** (`period-locks/drift.ts`, pure, computed on demand): for the latest frozen snapshot of each tax close and statement set whose period ends on or before the lock date, compare a live **input digest** with the snapshot's:

- **Statements:** `hashCanonical(inputsDigest)` — rows, anchors, debts, items, roles, allocations and movements, without `today`.
- **Tax closes:** a digest of `[id, accountId, date, amount, categoryId, workspaceId]` per row, plus the allocations, movements and statements hashes. It excludes `updatedAt`, so notes/tags edits don't count as drift.

The output is `{ kind, id, snapshotId, revision, changed: string[] }`. It's shown as a banner and returned by `get_period_lock`.

**Lock writes:**

- `POST /api/settings/period-lock` sets or advances the lock (attended).
- `POST /api/settings/period-lock/unlock` moves it back or clears it (attended; a non-empty reason is required).
- Every change appends a `PeriodLockEvent` in the same transaction.
- Tax-close final approval and statement issue offer "lock through this date" as an explicit checkbox.

### 3.8 Comparative P&L (R5.1)

1. **Fetch window:** the loader starts at `min(period start of the selected comparatives, O)`. `ROW_CAP` applies per column; `FETCH_CAP` rises to 60,000, with a hard error beyond it.
2. **Classification:** `classifyRows()` runs once over the whole window (classification is row-local). Lines are then **split by column before** bucket totals, warnings and readiness are computed.
   - Only the current column feeds `buildBalanceSheet` and current-period blockers.
   - Each comparative column gets `{ incomeStatement, coverageStatus: complete | partial | empty, unclassifiedCents, coverageGaps }`.
3. **Alignment:** `alignComparativePnl()` takes the union of group and category IDs and fills missing cells with 0. It computes `varianceCents = current − priorYtd` and `variancePctBps = round(varianceCents × 10,000 / |priorYtd|)` in integer math (`null` when `priorYtd = 0`), so expense increases read as increases.
4. **Variance notes** (`FinancialStatementSet.varianceNotes`, ≤ 500 chars each, app-only writes) print on the notes page.
5. **Issued prior year:** if an issued set exists for `fiscalYear − 1` as of its year-end, the `PRIOR_FY` column stays a fresh run (per FS-R8), and the notes print any net-income difference from the issued package.
6. **Snapshot version:** the payload bumps to `2026.2` (adding `comparatives`, `varianceNotes` and the deposit-income line). Renderers branch on `version`, and every stored `2026.1` payload must render byte-identically before and after the change (golden-file gate).

### 3.9 Ledger lines and splits (R6.1)

**Ledger-line contract:** `ledger/ledger-lines.ts`, plus a SQL view `"LedgerLine"` (`docs/sql/ledger-line-view.sql`) for raw-SQL consumers.

```ts
type LedgerLine = {
  lineId: string            // transactionId, or `${transactionId}:${splitId}`
  transactionId: string
  splitId: string | null
  accountId: string
  date: string              // YYYY-MM-DD (UTC calendar day)
  amountCents: Cents
  categoryId: string | null
  workspaceId: string | null
  payeeId: string | null
  description: string
}
```

An unsplit row yields one line. A split row yields one line per split and none for the parent.

Every module that aggregates by category or project reads lines, not transactions:

- Statements loader; tax-close report and transaction list.
- Accountant export (`mcp/finance-report.ts`) and `get_finance_export`.
- MCP `summarize_transactions`/`list_transactions` filters (`list_transactions` returns the parent with `splits[]`).
- Dashboard widgets (`widgets/data-fetcher.ts`), pivot (`api/pivot/route.ts`), `studio-kpis.ts` and project financials.
- Agent tools (`agent/finance-tools.ts`, `omni-agent.ts`).

Gate 3 (§6) enforces this inventory.

**Parent semantics:** saving splits clears the parent's `categoryId`, legacy `category` and `workspaceId`; unsplitting restores them from the single remaining line. A consumer that bypasses the view sees an uncategorized, unassigned row — a visible failure rather than silent misattribution. The following skip or refuse split parents with `409 HAS_SPLITS`: rules apply, the rules agent, payee category cascades, inline edits, `update_transaction`, change sets and property-change intents.

**Validation** (pure):

- 2–50 lines, each non-zero.
- `Σ lines = parent amount` exactly; mixed signs allowed.
- The category, workspace and debt on each line must be owned.
- A matched movement leg can't be split, and a split row can't be matched.

**Writes:** `PUT /api/transactions/[id]/splits` with `expectedSplitRevision`, in one transaction:

1. `updateMany({ where: { id, splitRevision: expected }, data: { splitRevision: { increment: 1 }, categoryId: null, category: null, workspaceId: null } })` must update exactly one row.
2. Then replace the lines.

The lock trigger checks the parent's date.

**Classification:** expansion is preprocessing in `load.ts`.

- `StatementRowInput` gains `lineId` and `splitId`; `ClassifiedLine` gains `splitId`; maps are keyed by `lineId`.
- Rule numbers 1–6 are unchanged.
- Rule 1: allocation lines with a `splitId` apply to that split line. A legacy allocation on a split row still applies at transaction level, but raises `ALLOCATION_IGNORES_SPLITS`.

**Tax close:** bulk allocation derives one allocation line per split line (`splitId`, the split's amount and property, treatment from the split's category) and records `sourceSplitRevision`. A later split edit makes the allocation stale (§3.2).

**Flag:** `LEDGER_SPLITS_ENABLED` gates the split editor and write APIs only. The view always expands existing splits.

### 3.10 Debt payment splits (R6.2)

Statement-driven and integer-cent, and it never invents a balance:

1. **Matching:** an active `DebtPaymentRule` matches outflows by account, payee or description.
2. **Window:** between consecutive `DebtBalance` anchors `a₁ < a₂` (from lender statements), principal paid is `P = B(a₁) − B(a₂)`. The matched payments sum to `S`, so interest and fees are `I = S − P`. Without two bracketing anchors, only owner-entered fixed splits are allowed.
3. **Odd payments:** a payment differing from `scheduledPayment` by more than $1 is flagged `EXTRA_OR_ODD_PAYMENT`. By default its excess counts as principal; the owner confirms.
4. **Distribution:** each scheduled payment gets a preview interest share.
   - Use the declining balance at `rateMilliPct = interestRatePct × 1000`, which is exact for `Decimal(6,3)` (6.125% → 6125).
   - `interest = roundHalfUp(balanceCents × rateMilliPct / 1_200_000)`, in BigInt.
   - Scale the shares so the window's interest equals `I` (largest remainder; the residual cent goes to the last payment).
5. **Year-end true-up:** when `Debt.interest1098` has an entry for the year, that year's interest lines must sum to it; the difference is proposed on December's payment.
6. **Output:** proposed `TransactionSplit` lines (principal with `debtId`, plus interest) as a batch for browser approval. Leases can't be matched; payees with `LEASE_IN_LOAN_PRINCIPAL` hits are refused.

### 3.11 Direct bills (R7.1)

- **Ownership:** `billOwnerWhere(userId) = { userId, vendor: { userId }, OR: [{ workOrderId: null, workspace: { userId } }, { workOrder: { userId, workspace: { userId } } }] }`.
- **MCP output:** `list_bills` returns `workOrderId: string | null`, `projectId: string | null` and `source`. Update `output-schemas.ts` and `docs/finance-mcp.md`.
- **Accounting:** bills never enter the P&L, the tax close or the cash flow; their payment rows do. Linking a bill to a payment row makes that row non-editable through MCP and change sets (`editableTransactionWhere`), by design.
- **Email-created bills** (`source: EMAIL`, `status: RECEIVED`) need an existing vendor match. Payment instructions and bank details in an email are never stored.

### 3.12 Email-in (R7.2)

1. **Receiving:** Resend receiving on `inbound.backoffice.cv` (MX record). The address is `receipts+<token>@inbound.backoffice.cv`; any local part reaches the webhook, and only the token matters.
2. **Webhook:** `POST /api/webhooks/inbound-receipt`, already public via `/api/webhooks/(.*)`.
   - Verify the Svix signature (`svix-id`, `svix-timestamp`, `svix-signature`, 5-minute tolerance); otherwise return 401.
   - The payload is **metadata only**: `email_id`, `from`, `to`, `received_for`, `subject` and attachment metadata.
3. **Routing:**
   - Look for the token in `received_for` first, because auto-forwards keep the original `To`; then check `to`/`cc`.
   - Match `sha256(token)` against `tokenHash`, or against `previousTokenHash` until `previousValidUntil` — a 14-day grace period, because rotation breaks forwarding rules.
4. **Dedupe and record:**
   - Insert an `InboundEmail` keyed by `providerEmailId` (unique, so retries are no-ops).
   - Set `senderTrust = OWNER_VERIFIED` when `from` matches one of the owner's verified Clerk addresses, else `UNVERIFIED`.
   - Enforce 50 emails/day per alias.
   - Return 200, then call `enqueueJob('inbound-receipt', { inboundEmailId })`.
5. **Job:**
   - Fetch the body and headers (Received Emails API) and the attachments (Attachments API). Download URLs expire after 1 hour, so re-list on every attempt and never persist them.
   - Accept up to 5 attachments of ≤ 10 MB each (`application/pdf`, `image/jpeg`, `image/png`, `image/webp`). Store each original privately (`originalFileKey`), plus a thumbnail.
   - Extraction:
     - Images → `extractReceiptDataFromImage`.
     - PDFs → OpenRouter `file-parser` (as in `/api/upload/pdf`) → `extractReceiptData(markdown)`.
     - No attachments but a receipt-shaped HTML/text body → sanitized text → `extractReceiptData`.
   - Extraction is schema-constrained JSON. Extracted text is data and can't trigger actions.
6. **Rows:** `Receipt(source: EMAIL, status: NEEDS_REVIEW)`, deduped by `originalHash` and content as today. An invoice-shaped document creates a draft `Bill(source: EMAIL)` only when the vendor matches an existing `Vendor`; otherwise the receipt carries `suggestedBill` fields for confirmation in the app.
7. **Matching:** reuse the `suggest-transactions` scoring, extracted from its route into `receipt-matching.ts`. HIGH-confidence auto-link happens only for `OWNER_VERIFIED` senders; unverified senders get suggestions only.
8. **Gmail forwarding confirmation** (from `forwarding-noreply@google.com`): shown in the inbox view with its code, never auto-confirmed.
9. **Inbox view:** lists `InboundEmail` statuses and ignore reasons, so "why didn't it show up" has an answer.
10. **Latency:** the immediate in-process drain usually finishes within 2 minutes; otherwise the 10-minute cron drain picks it up.

### 3.13 1099 readiness (R8.1)

1. **Scope:** ledger lines in the tax year from the accounts in that year's tax close (or owner-marked business accounts), excluding `PERSONAL` workspaces.
2. **Candidates** are defined positively:
   - Outflow lines in the service groups: Repairs, Cleaning & maintenance, Landscaping & grounds, Management fees, Commissions, and Legal & other professional fees.
   - Owner-tagged categories.
   - `CAPITAL_PURCHASE` lines paid to a 1099-trackable vendor (contractor labour on improvements).

   Never candidates: supplies/goods, rent, utilities, taxes, insurance, interest, HOA dues, and lines classified `TRANSFER`, `CARD_PAYMENT`, `LOAN_PRINCIPAL`, `OWNER_DRAW` or `DEPOSIT_RETURNED`.
3. **Payment method:** payment-card and payment-network payments are excluded into `excludedNetworkCents` and flagged for review (personal P2P payments may still be the payer's to report). These are:
   - Lines on `CREDIT_CARD` or `DEBIT_CARD` accounts.
   - Lines on cash accounts whose memo marks a card or network settlement: POS/debit-card markers, PayPal, Venmo, Square, Stripe, Cash App.

   Zelle, ACH, checks and cash stay on the reportable path. The patterns live in a versioned table, and the owner can override per payee.
4. **Vendor resolution:** `Bill.vendorId` when the line pays a bill, else `Payee.vendorId`. Unlinked payees whose candidate totals are at or above the threshold → `UNLINKED_PAYEE_REVIEW`.
5. **Exemptions:** C and S corporations (including LLCs taxed as corporations), tax-exempt organizations and government entities → `EXEMPT`, except `isAttorney` vendors, which are always listed.
6. **Thresholds** (`thresholds.ts`):
   - 2025 → 60,000¢; 2026 → 200,000¢; 2027 → 210,000¢ ($2,100, IRS Rev. Proc. 2026-35 §.52, verified 2026-12-11 against the IRS-published PDF).
   - 2028 onward → inflation-adjusted, entered only when published. Until then the report refuses, with "threshold not published".
   - The rule is "or more", so the comparison is `≥`.
7. **Statuses:** `READY`, `MISSING_W9`, `MISSING_TIN`, `MISSING_ADDRESS`, `UNKNOWN_CLASSIFICATION`, `BELOW_THRESHOLD`, `EXEMPT`. The report header says: "Potentially reportable — reporting applies only to payments made in the course of a trade or business; the preparer determines."
8. **Outputs:**
   - An app report.
   - A CSV export (attended download).
   - MCP `preview_1099_readiness`, returning totals, statuses and `tinStatus: PRESENT | MISSING` only — no digits, addresses, document names or URLs.

### 3.14 Cash flow (R9.1)

**Cash** = in-scope accounts of `AccountKind` `CASH`, i.e. every type except `CREDIT_CARD`. Trust accounts are restricted cash: included and disclosed.

**Sections** (integer cents):

- **Operating (A):** net income, plus the depreciation add-back, minus non-cash deposit income (R), minus disposal gain (G), plus deposit cash movements (`DEPOSIT_HELD + DEPOSIT_RETURNED` buckets).
- **Investing (B):** `CAPITAL_PURCHASE` + `ASSET_SALE_PROCEEDS`.
- **Financing (C):** `LOAN_PROCEEDS` + `LOAN_PRINCIPAL` + `OWNER_CONTRIBUTION` + `OWNER_DRAW` + the **net change in credit card balances owed**, `−(CardBalance(D) − CardBalance(O))`.
  - Policy, disclosed in the notes: card balances are treated as short-term borrowings. Card-funded spending therefore appears in its natural section, and the borrowing appears in financing.
- **Reconciling lines (R):** transfers with accounts outside scope (`TRANSFER + CARD_PAYMENT` buckets) and unclassified activity. Each is printed with its waiver text when waived.

**Tie-out:** `netChange = A + B + C + R`. Opening and closing cash come from `balanceAt` on anchors. `unreconciledCashDifferenceCents = (closing − opening) − netChange`.

**Identity (property-tested):** `(closing − opening) − (A + B + C) = attribution.rollForwardCents + attribution.transfersCents + attribution.unclassifiedCents`. So the printed "Unreconciled cash difference" equals `attribution.rollForwardCents` — missing or duplicate imports — and is never plugged.

Proof sketch: buckets sum to gross activity S, and net income = REVENUE + EXPENSE + non-cash items. Substituting into A + B + C cancels the non-cash items and leaves `S − TRANSFER − CARD_PAYMENT − UNCLASSIFIED − ΔCardBalance`. Then `ΔCash − (A + B + C) = (ΔB − S) + transfers + unclassified`, where `ΔB = ΔCash + ΔCardBalance` (signed card balances).

**Outputs:** preview, frozen snapshot (payload `2026.3`), a PDF page after the balance sheet, and an XLSX `Cash Flow` tab.

### 3.15 Fixed assets (R10.1)

- **Recommended schedule** (pure):
  - Basis = cost − §179 − bonus, where bonus = `bonusPct × (cost − §179)`.
  - The GDS method (SL / 200DB / 150DB, switching to SL when SL becomes larger) runs over `recoveryMonths` with the asset's convention: mid-month for buildings, half-year otherwise.
  - Mid-quarter applies when more than 40% of the year's non-real-property basis was placed in service in Q4; this raises `MID_QUARTER_REQUIRED`.
  - Integer cents. The schedule never exceeds the depreciable basis, and `LAND` never depreciates.
  - Labelled "Recommended — the preparer's Form 4562 governs".
- **Posting** (attended): the owner posts monthly `DepreciationEntry` rows (`basis: RECOMMENDED | PREPARER`) — for example a full year from the preparer's annual figure, spread by month with largest remainder. Monthly keys make overlaps impossible and give interim statements exact YTD depreciation.
- **Statements:**
  - A property's fixed assets come from the schedule **or** from legacy `BalanceItem`s — all-or-nothing, for all dates.
  - `convertLegacyItems(workspaceId)` creates `LAND` and building assets from the legacy cost (the owner enters the land share), and sets `priorAccumulatedDepreciation` from the legacy item at its date.
  - Conversion refuses unless the schedule reproduces the legacy net book value at the conversion date, or the owner records the difference with an explanation.
  - Depreciation in net income = Σ posted entries in the period (the same single source as the balance sheet).
- **Promotion** (attended): `promote(lines[], assetDraft)` creates `FixedAssetSource` rows (unique `lineKey`). In the same approved operation, it recategorizes each source line to a `CAPITAL_PURCHASE`-role category (change-set CAS; the lock applies). A line can fund only one asset.
- **Disposal** (attended):
  - Sets `disposedDate` and `saleProceeds`, and posts the final month.
  - Removes the asset's cost and accumulated depreciation, and records the gain/loss non-cash item (§3.5).
  - The proceeds rows use `ASSET_SALE_PROCEEDS`.
- **MCP:** read via `list_fixed_assets` and `preview_depreciation_schedule`. `create_fixed_asset` is only for existing assets from a prior Form 4562 (`provenance: OWNER_STATED`; no promotion, no posting).

### 3.16 Mileage (R10.2)

- **Rates** (`rates.ts`; code, versioned, sources cited), in tenths of a cent:

  | Period | Rate | Source |
  |---|---|---|
  | 2024 | 670 | IR-2023-239 |
  | 2025 | 700 | IR-2024-312 |
  | 2026-01-01 to 2026-06-30 | 725 | IR-2025-128 |
  | 2026-07-01 to 2026-12-31 | 760 | IR-2026-29 |

  Rates are looked up by trip date. A trip with no rate is rejected.
- **Deduction** per rate period = `roundHalfUp(Σ milesHundredths × (roundTrip ? 2 : 1) × rateTenthCents / 1000)` cents.
- **Where it appears:** only in the tax close, as a non-cash Auto & travel adjustment per property. It is excluded from the statements' P&L, cash totals and cash flow.
- **`recordedAs`** defaults to `RECONSTRUCTED` when the trip is entered more than 7 days after its date, or when it comes through MCP (`provenance: OWNER_STATED`). The export shows both the trip date and the entry date.

### 3.17 Proration (R10.3)

- **Source:** candidate expense lines on `SHARED_OVERHEAD` workspaces in the close.
- **Targets:** `isScheduleUnit` properties. `PropertyType.LAND` is excluded by default: vacant land isn't a rental unit, and the preparer decides how its carrying costs are treated.
- **Weights** (positive integers):
  - `EQUAL`: 1.
  - `UNIT_COUNT`: number of units.
  - `SQUARE_FOOTAGE`: the unit sum, or the property's square footage.
  - `GROSS_RENT_SHARE`: the year's rent in cents. If all are zero, it's an error; choose another method.
  - `CUSTOM_WEIGHTS`: owner-entered.

  With `timeWeighted`, multiply each weight by the days owned in the tax year (from `PropertyProfile.purchaseDate`; a missing date means a full year, with a warning).
- **Algorithm**, per category group with total `T`:
  1. `share_i = floor(|T| × w_i / W)`, in BigInt.
  2. Distribute the remaining cents by descending remainder `(|T| × w_i) mod W` (an exact integer comparison); break ties by `workspaceId` ascending.
  3. Apply the sign of `T`.

  Invariant: `Σ share_i = T`. Source rows are untouched.
- **Saving** a policy is attended and bumps `revision`. The tax-close snapshot pins `{ revision, method, weights, days }`, and the XLSX gains a Proration Schedule tab. The statements don't prorate in v1.

---

## 4. API routes and app surfaces

- Authenticated routes use `authedRoute` + zod, with owner scoping.
- Attended routes use a shared `attendedRoute` helper extracted from `taxCloseRoute`/`statementsRoute`: cookie session, no `Authorization` header, exact same origin.
- Every new page ships a `page.capabilities.ts` sidecar (`pnpm run build:capabilities --check`).

| Phase | App pages | API routes |
|---|---|---|
| **1** | Project settings (accounting role); `/transactions/change-sets/[id]` (grouped attribution review); `/tax-close/[closeId]/batches/[batchId]`; deposit roll-forward tab in `/projects/[slug]/leases`; lock card and drift banner in `/settings`; comparative columns and variance notes in `/financial-statements/[setId]` | `PATCH /api/projects/[id]` (`accountingRole`); `POST /api/finance/attribution/suggest` (read); `POST /api/finance/attribution/proposals`; `POST /api/finance/change-sets/[id]/apply\|discard` (existing, attended); `POST /api/finance/tax-close/[closeId]/allocation-batches`, `GET …/[batchId]`, `POST …/[batchId]/apply\|discard\|revert` (attended); `POST /api/finance/tax-close/[closeId]/movement-batches` (+ apply/discard, attended); `POST /api/categories/statement-roles/preview`, `POST /api/categories/statement-roles/apply` (attended); `GET /api/finance/deposits/rollforward`, `POST\|DELETE /api/finance/deposits/events` (attended); `GET /api/finance/tax-warnings?year=`; `GET /api/settings/period-lock` (incl. drift), `POST /api/settings/period-lock` and `…/unlock` (attended); `PUT /api/finance/statements/[setId]/variance-notes` (attended) |
| **2** | Split drawer in `/transactions`; payment-rule panel on debts; direct bill modal in `/vendors`; email-in settings + inbox in `/receipts`; `/tax-1099` | `GET\|PUT\|DELETE /api/transactions/[id]/splits`; `GET\|PUT\|DELETE /api/finance/debts/[debtId]/payment-rule`, `POST …/payment-rule/proposals`; `POST /api/bills`, `PATCH\|DELETE /api/bills/[billId]`; `GET /api/receipts/inbound-alias`, `POST /api/receipts/inbound-alias/rotate` (attended); `GET /api/receipts/inbound`; `POST /api/webhooks/inbound-receipt`; `PATCH /api/vendors/[vendorId]` (tax profile; TIN entry app-only); `PATCH /api/payees/[id]` (`vendorId`); `GET /api/finance/tax-1099?year=`; `GET /api/finance/tax-1099/export?year=` (attended) |
| **3** | Cash flow in `/financial-statements/[setId]`; `/fixed-assets`; `/mileage`; proration in `/tax-close/[closeId]` | Existing statements preview/export routes (payload `2026.3`); `GET\|POST /api/finance/fixed-assets`, `PATCH\|DELETE …/[id]`, `POST …/convert`, `POST …/promote`, `POST …/[id]/depreciation`, `POST …/[id]/dispose` (attended except GET); `GET\|POST\|PATCH\|DELETE /api/finance/mileage`; `GET\|PUT /api/finance/tax-close/[closeId]/proration` (PUT attended) |

> **Status update (2026-12-11, UI consolidation):** the app surfaces above shipped as designed, then tax controls were pulled out of everyday pages into one tucked-away `/tax` hub (sidebar: View Finances → More Options → Tax Hub). Current homes: period lock card in `/tax#period-lock` (was `/settings`); vendor TIN entry and 1099 tax-profile editing in `/tax#vendor-tins` (vendor detail keeps only non-tax fields; `PATCH /api/vendors/[vendorId]` unchanged); project accounting role is MCP-only (`update_project`, project-page editor removed); deposit roll-forward panel removed from `/projects/[slug]/leases` (deposit APIs/MCP unchanged); attribution-preview and tax-warnings panels removed from `/transactions` (guardrail APIs/MCP unchanged; scoped warnings still render inside tax-close/statements review). 1099 category/payee controls likewise left the normal pages — the underlying tags and MCP tools are unchanged, and TINs remain app-only, now entered from `/tax`. No API, MCP, or schema changes accompanied this UI move.


---

## 5. MCP

Every tool follows `docs/mcp-product-parity.md`: typed schemas, fixed-2 decimal strings, explicit currencies, owner scoping, no PII or file URLs. There are three execution modes; everything else is app-only:

- **Read.**
- **Propose:** stores an intent and returns a review path; never applies.
- **Owner-stated:** single-record data entry, recorded with provenance.

Batch approval is browser-session only (owner decision, 2026-11-30). *Amendment (2026-12-06): with `MCP_DIRECT_APPROVAL_ENABLED=1` deployed, batch approvals (allocation batches, statement-role batches) are additionally resolvable through the MCP client after in-conversation owner confirmation; browser review remains available at every review path. See `docs/mcp-product-parity.md` execution modes.*

| Phase | Read | Propose | Owner-stated / direct (existing contracts unchanged) | App-only |
|---|---|---|---|---|
| **1** | `suggest_property_attribution`, `preview_bulk_allocation`, `preview_statement_roles`, `list_tax_warnings`, `get_deposit_rollforward`, `get_period_lock` (incl. drift); comparatives inside `preview_financial_statements` | `propose_property_attribution`, `propose_bulk_allocation`, `propose_movement_batch` | `update_category`, `apply_allocation`, `apply_movement_match`, property-change intents | Applying/reverting batches, batch role apply, deposit events, lock/unlock, variance notes |
| **2** | `get_transaction_splits`, `preview_debt_payment_splits`, `preview_1099_readiness` (TIN status only); `list_receipts` gains `source` | `propose_debt_payment_splits` | `set_transaction_splits` (single row; `expectedSplitRevision` + idempotency key), `create_direct_bill` (draft), `link_payee_to_vendor`, `update_vendor_tax_profile` (no TIN) | Alias view/rotation, TIN entry, 1099 CSV download |
| **3** | `list_fixed_assets`, `preview_depreciation_schedule`, `list_mileage_trips`, `preview_overhead_proration`; cash flow inside `preview_financial_statements` | — | `create_mileage_trip` (`RECONSTRUCTED`), `create_fixed_asset` (existing assets from a prior Form 4562) | Promotion, posting depreciation, disposals, legacy conversion, saving a proration policy |

---

## 6. Release gates

Each phase must pass **all** of its gates before its flag is enabled for the owner.

**Container-readiness exit (current Phase 2 build tranche, 2026-12-09):** before the owner's real material arrives, the tranche is done when — on synthetic/edge fixtures only — (a) every intake path it will use (bank CSV/Excel/PDF import incl. structure detection and locked-row skip-and-report; debt statements → anchored preview or owner-entered fixed splits; vendor/W-9 details → classification and status worklists) completes preview-first with totals unchanged on dry runs; (b) ambiguous, duplicate or unmatched material lands in visible exception/worklist surfaces with counts and dollars, never in silent writes; (c) the owner-facing panels (splits drawer, debt payment-rule panel, 1099 tagging/payee-rule controls) pass browser round-trips; and (d) the arrival runbook (staged intake → preview → owner review → apply → H5, per material type) is recorded in the handover. Container readiness is **not** reliance: real-data H5 sign-off, preparer review and any filing use remain post-arrival gates, as are the §7 rotation-before-TIN rule and all per-step owner approvals for prod DDL/push/deploy.

1. **Pure-core invariants** (Vitest + property tests):
   - Split expansion preserves `Σ buckets === grossActivityCents`, and `Σ split lines === parent`.
   - Equity attribution components sum to Δ with deposit income, depreciation entries and disposals present.
   - The cash-flow identity (§3.14) holds for random fixtures, including card-funded spending and waived residuals.
   - Proration gives `Σ = T` for arbitrary integer weights, negative and prime totals, time weighting and ties.
   - Depreciation never exceeds basis, `LAND` never depreciates, and posted months can't overlap.
   - Mileage rates are looked up by trip date, including 2026-06-30 → 72.5¢ and 2026-07-01 → 76¢.
   - 1099: credit-card, debit-card and payment-app exclusions; goods are never candidates; attorney and corporation rules; boundaries at 599.99/600.00 (2025), 1,999.99/2,000.00 (2026) and 2,099.99/2,100.00 (2027, Rev. Proc. 2026-35 §.52).
   - Debt splits: integer math at 6.125%; scaling hits the anchor-derived interest exactly; odd payments are flagged.
   - Guardrails: fixtures for every rule, plus false-positive fixtures (utility "Gas", "DEPOSITO").
2. **Real-database tests** (disposable Postgres, with `docs/sql` applied after `db push`):
   - The lock trigger blocks every writer covered by §3.7: app routes, MCP, change sets, property changes, rules apply, payee cascade, reset-categories, bulk delete, account delete (cascade), and project and category deletes (SetNull). It still allows notes/tags edits, and imports skip and report.
   - Allocation batch: a stale row → 409 with nothing written; P2034 retry; replay is idempotent; revert creates new versions without collisions.
   - Movement batch: a leg claimed after the proposal → 409.
   - Split PUT: a CAS conflict → 409.
   - Owner isolation (foreign IDs → 404) for every new model and route.
3. **Cross-surface parity:** with split rows present, totals by category and by project are identical across the statements, tax close, accountant export, `summarize_transactions`, `get_finance_export`, pivot, dashboard widgets and Studio KPIs. A lint/test inventory fails when a new module aggregates `Transaction` by category or project without the ledger-line view.
4. **Snapshot compatibility:** every stored `2026.1` statements payload and every stored tax-close snapshot renders byte-identically before and after the change (golden files). New payloads stay byte-identical across re-downloads after ledger edits.
5. **Flags:** turning any flag off leaves totals unchanged — splits are still expanded, locks still enforced, deposit roll-forwards still used.
6. **Security and MCP governance:**
   - Webhook signatures are verified (invalid → 401), and retries are deduped by `email_id`.
   - Unverified senders never auto-link; attachment limits hold; inbound originals never get public URLs.
   - `preview_1099_readiness` contains no TIN digits, addresses or URLs.
   - `secret-box` purposes can't open each other's ciphertext.
   - No MCP tool can apply or revert a batch; catalogs are unchanged with flags off; propose tools write only intents.
7. **Pilot replay on GMAS 2025** (read-only first):
   - Guardrails flag at least:
     - 50 `STANDARD_MILEAGE_CASH_ROW`;
     - 12 `LEASE_IN_LOAN_PRINCIPAL` (via the pending role suggestion);
     - 12 `INTEREST_AS_RENT`;
     - `RENT_IN_DEPOSIT` on the $2,940 and $360 receipts;
     - `DEPOSIT_EQUALS_RENT_MULTIPLE` on $2,940 and $4,040;
     - 2 `NET_RENT_RECEIPT` ($1,600 and $1,605);
     - 11 `PROPERTY_TAX_UNATTRIBUTED`;
     - `PROPERTY_TAX_TIMING` for the January/December pairs.
   - Guardrails flag nothing on the Atmos Energy rows or the "DEPOSITO" deposits.
   - Attribution suggestions cover the memo-addressed `Business` rows with HIGH confidence.
   - Bulk allocation sends every rent and expense row on `UNATTRIBUTED`/`PERSONAL` workspaces to exceptions, and final approval rejects candidate lines on them.
8. **Standard checks:** `pnpm lint`, `pnpm test`, `pnpm test:tz`, `pnpm run build:capabilities --check`, `pnpm build`, `pnpm validate:sql`, the Postgres suites, and the `docs/mcp-product-parity.md` inventory check.

---

## 7. Security and privacy

- **Secrets:** `secret-box` takes a purpose (`bank-import`, `inbound-alias`, `vendor-tin`), with keys derived per purpose as `sha256(purpose ‖ ':' ‖ ENCRYPTION_SECRET)`, so existing bank-import ciphertexts still open. A missing `ENCRYPTION_SECRET` fails closed everywhere, including `doc-token.ts`, which today falls back to `'dev-secret'`.
- **TINs:** stored only as `taxIdCipher`, and entered and shown (last 4 digits) only in the app. MCP gets `tinStatus` only.
- **Files:** inbound originals and W-9s use private storage with short-lived signed URLs, never public `ufsUrl`s.
- **Email-in:** the address acts as a bearer secret, and sender trust is a label, not authentication. Nothing from an email creates vendors, payment details or ledger rows, and unverified senders never get auto-links. Extraction output is treated as data.
- **W-9 portal prerequisites** (deferred, R8.2):
  - A public UploadThing router that validates the token in middleware (the `vendorDocument` router requires a Clerk session).
  - `/vendor-w9/(.*)` added to `isPublicRoute`.
  - Store only a token hash; single use; rate limits; private storage.
- **Credentials:** rotate the Neon credential noted in the sibling SDDs before any TINs or W-9s are stored.

---

## 8. Decisions recorded

| # | Decision | Rationale |
|---|---|---|
| D1 | Workspace accounting roles gate Schedule E attribution | `Business` and `Personal` are property-typed in the pilot, so a type check alone lets catch-alls pass |
| D2 | Ledger splits are canonical for category and project; allocations reference split lines | One source of truth; allocations add only treatment and filing owner |
| D3 | Batch writes are stored intents approved in the browser | `mcp-product-parity.md` mode 3, the C2 precedent, and the owner decision of 2026-11-30 |
| D4 | Bulk allocations record what they were derived from, and go stale | A recategorization must never be silently overridden by rule 1 |
| D5 | Deposit events unify the tax close, balance sheet and roll-forward, and replace the blanket final-approval block | Otherwise the pilot can't finalize, and three sources of truth would drift |
| D6 | Non-cash items are a closed registry consumed by the P&L, balance sheet and cash flow | Keeps the equity tie and the cash-flow identity exact |
| D7 | Period lock = database triggers + drift detection | Too many writers and cascades for per-route checks, and global changes can't be row-locked |
| D8 | Debt splits are derived from lender balances, not amortization formulas | Simple-interest loans and extra payments break formulas; balances are never invented |
| D9 | Depreciation entries are monthly | No overlaps by construction, and exact interim YTD figures |
| D10 | Card balance changes are financing in the cash flow statement | Conservative operating cash flow; the policy is disclosed |
| D11 | Mileage is tax-close only | It's a tax computation, not a book expense |
| D12 | Escrow and the W-9 portal are deferred | No pilot evidence for escrow; W-9 storage needs the privacy prerequisites first |
