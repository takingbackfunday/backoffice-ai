# SDD: Canonicalize `Workspace` → `Project` / `projectId`

**Status:** Closed and archived · 2026-12-22 · Production release `v394`

## Closeout

The approved scope is complete through Phase 4 Step A. PostgreSQL and Prisma use `Project` / `projectId`. The database changes added 10 foreign keys and five indexes and aligned `LedgerLine` with the renamed columns. [Migrations 9 and 10](../migrations.md) were applied to production on 2026-12-21.

| Release | Record | Delivered |
|---|---|---|
| v393 | [PR #11](https://github.com/takingbackfunday/backoffice-ai/pull/11) · `9851cf2` | Additive REST/MCP compatibility, naming guard, ownership and allocation safeguards, reproducible statement PDFs. |
| v394 | [PR #12](https://github.com/takingbackfunday/backoffice-ai/pull/12) · `ff7801c` | Separate Phase 5 follow-up: simpler client state, shared mileage reads, narrower debt queries and scoped snapshot counts. |

**Verification:** Both releases passed PR and post-merge CI, deployed to Fly.io and passed production health checks. For v394, local verification passed 2,386 unit/browser tests, 304 disposable PostgreSQL tests, 124 tests per timezone, the migration rehearsal, 27 SQL checks and the production build. Authenticated Playwright smoke was waived for v393 and was not run for v394.

**Compatibility decision:** Step B remains deferred. New callers use `projectId`; existing REST/MCP aliases remain supported until client migration is confirmed and the owner approves retirement. Preserve historical JSON, sealed evidence, snapshots and hashes even after live aliases retire. See [current MCP contracts](../finance-mcp.md) and [repository guidance](../../CLAUDE.md).

<details>
<summary>Original proposal (2026-12-21) — historical instructions and unchecked planning checklist, not an active backlog</summary>

**Base branch:** `main` @ `2d087bf`
**Audience:** Humans and smaller/less-capable coding models executing one task packet at a time.

---

## 0. Read This First (Hard Rules for Executors)

Read every rule in this section before making **any** edit.

1. **One entity, one canonical name: `Project` / `projectId`.**
   - Today, Prisma calls the table `Workspace` (`@@map("Project")`), Postgres calls it `"Project"`, 15 of 19 scalar FK columns are already `"projectId"`, 4 oddball DB columns are `"workspaceId"`, URLs are `/projects/*`, and MCP tools are `list_projects` / `get_project` / `update_project`.
   - **Never** rename Postgres `"Project"` to `"Workspace"`.
   - **Never** create `/workspaces/*` routes.
2. **Execute one Task Packet at a time, in order, on its own branch or PR.**
   - Do **not** combine Phase 2 (DB DDL) and Phase 3 (Prisma codemod) into one PR.
   - Do **not** run `git push` unless the user explicitly asks.
   - Do **not** deploy (`fly deploy`) unless the user explicitly asks.
3. **Never run blind find-and-replace.**
   - Do **not** rename `ReviewWorkspace` (`src/components/review/review-workspace.tsx`). It is the Review screen component, unrelated to `Project`.
   - Do **not** rename DB enum `"WorkspaceAccountingRole"` in Postgres (it is cosmetic metadata; only optional Prisma-side `@@map` is allowed).
   - Do **not** silently rename external JSON/wire keys or stored JSON fields (`customWeights`, `CloseSnapshot.scope`, saved MCP payloads) inside a code-only codemod.
4. **Database rules (from `CLAUDE.md`):**
   - `psql` is **not** installed. Run ad-hoc read queries with Node + `@neondatabase/serverless` inside a single-quoted heredoc (`<< 'EOF'`).
   - **Never** run `prisma db push` against production. Only disposable test databases.
   - Prisma CLI needs `DIRECT_URL` (non-pooled Neon URL, **no** `-pooler` in hostname). For `pnpm build` without a real DB, pass `DIRECT_URL="postgresql://x:x@localhost/x"`.
   - `RETURNING` returns `[]` on Neon serverless. Use `SELECT` before any delete/update check.
   - Always check `pnpm validate:sql` after touching raw SQL or DB columns.
5. **STOP gates:** If a task says **STOP AND ASK**, do not guess, improvise, or work around it. Stop and report the exact blocker.
6. **Commit discipline:** Commit locally without pushing. Keep commits scoped to a single Task Packet.

---

## 1. Current State Reference (Verified @ `2d087bf`)

### 1.1 Schema inventory (`prisma/schema.prisma`)

- Core model: `model Workspace` (L463–488), `@@map("Project")`.
- Enums:
  - `enum WorkspaceType` (L516–522), `@@map("ProjectType")`
  - `enum WorkspaceAccountingRole` (L509–514), **no `@@map`** (DB type is `"WorkspaceAccountingRole"`)
- **9 FK-enforced child tables** (all reference `"Project"("id")`):
  - **6 mapped** (`workspaceId @map("projectId")`):
    - `Transaction` (L143) — nullable, `ON DELETE SET NULL`
    - `TransactionSplit` (L187) — nullable, `ON DELETE RESTRICT`
    - `CategorizationRule` (L347) — nullable, `ON DELETE SET NULL`
    - `ClientProfile` (L528) — NOT NULL, `@unique`, `ON DELETE CASCADE`
    - `PropertyProfile` (L720) — NOT NULL, `@unique`, `ON DELETE CASCADE`
    - `Bill` (L1500) — nullable, `ON DELETE RESTRICT`
  - **3 unmapped** (DB column is literally `"workspaceId"`):
    - `TimeEntry` (L493) — NOT NULL, `ON DELETE CASCADE`, indexed
    - `Receipt` (L1296) — nullable, `ON DELETE SET NULL`
    - `WorkOrder` (L1452) — NOT NULL, `ON DELETE RESTRICT` (Prisma default)
- **10 loose scalar tables (NO FK, NO Prisma relation):**
  - **9 mapped** (`workspaceId @map("projectId")`):
    - `SecurityDepositEvent` (L865) — **NOT NULL**, indexed `[userId, workspaceId, date]`
    - `TaxClose` (L1711) — nullable, indexed `[workspaceId]`
    - `AllocationLine` (L2016) — nullable, **no index**
    - `Debt` (L2139) — nullable, **no index**
    - `DebtPaymentRule` (L2199) — nullable, **no index**
    - `EscrowEntry` (L2230) — nullable, indexed `[workspaceId, date]`
    - `BalanceItem` (L2318) — nullable, **no index**
    - `FixedAsset` (L2366) — nullable, indexed `[userId, workspaceId]`
    - `MileageTrip` (L2426) — nullable, indexed `[workspaceId]`
  - **1 unmapped** (DB column is literally `"workspaceId"`):
    - `RuleSuggestion` (L382) — nullable, **no index**, plus denormalized `workspaceName` (L383)
- **3 array / derived loose columns (no FK possible in Postgres):**
  - `OverheadProrationPolicy.targetWorkspaceIds String[]` (L1749) + `customWeights Json?` (L1750, keys are project IDs)
  - `AllocationSet.derivedWorkspaceId String?` (L1991)
  - `FinancialStatementSet.personalWorkspaceIds String[]` (L2458)

*(Verified totals: 15 `@map("projectId")` + 4 unmapped `"workspaceId"` = 19 scalar columns; 9 FK-enforced + 10 loose.)*

### 1.2 Standard verification commands

Use only commands that exist in `package.json`:

```bash
pnpm test                              # Vitest unit/render suite
pnpm lint                              # ESLint
npx tsc --noEmit                       # Typecheck
pnpm run build:capabilities --check    # Page sidecar check
DIRECT_URL="postgresql://x:x@localhost/x" pnpm build   # Full Next.js + Prisma generate build
DIRECT_URL="<real-direct-url>" pnpm validate:sql       # EXPLAIN all raw SQL queries
DIRECT_URL="<real-direct-url>" pnpm db:guards          # Apply & verify 3 guard scripts
DIRECT_URL="<disposable-pg-url>" pnpm db:migrate:deploy # Apply migrations to disposable PG
```

Postgres integration suites available (`package.json`):
- `pnpm test:ledger-postgres`
- `pnpm test:allocation-batches-postgres`
- `pnpm test:obligations-postgres`
- `pnpm test:property-postgres`
- `pnpm test:financial-statements-postgres`
- `pnpm test:splits-postgres`
- `pnpm test:tax1099-postgres`
- `pnpm test:debt-splits-postgres`
- `pnpm test:inbound-postgres`
- `pnpm test:final-approval-postgres`
- `pnpm test:phase-c-postgres`

---

## 2. Architecture & Target State

After all 4 phases complete:

| Layer | Target convention |
|---|---|
| Postgres table | `"Project"` (unchanged) |
| Postgres FK columns | `"projectId"` with real FK constraint + explicit `ON DELETE` |
| Postgres enum | `"ProjectType"` (unchanged); `"WorkspaceAccountingRole"` left as-is in DB |
| Postgres view `LedgerLine` | Exposes `t."projectId" AS "projectId"` / `s."projectId" AS "projectId"` (no fake `"workspaceId"` alias) |
| Prisma schema | `model Project` (no `@@map`), `enum ProjectType` (no `@@map`), `projectId` fields (no `@map("projectId")`) |
| Internal TypeScript | `prisma.project.*`, `projectId`, single `requireProject(...)` helper in `src/lib/authz.ts` |
| REST API | `/api/projects/*`, `projectId` everywhere (legacy `workspaceId` accepted as deprecated alias only where needed during transition) |
| MCP tools | `list_projects` / `get_project` / `update_project`, `projectId` everywhere (deprecated `workspaceId` alias during transition) |
| User-facing UI copy | Always `Client` / `Property` / `Project` via `src/lib/terminology.ts` / `assignmentLabel()`. Never `"workspace"`. |

---

## 3. Phase 1 — Bugs, Dead Code, UI Copy, Docs *(No DB Change)*

Branch name suggestion: `fix/project-canonicalization-phase-1`

### Task 1.1 — Fix `POST /api/projects/[id]/work-orders` ownership checks
- **Why:** Security bug. Route only checks `requireWorkspace(userId, params.id)` and writes `vendorId`, `jobId`, and `maintenanceRequestId` verbatim. Foreign IDs can link and echo back via `include`.
- **Files to edit:**
  - `src/app/api/projects/[id]/work-orders/route.ts`
  - Add test sibling `src/app/api/projects/[id]/work-orders/route.test.ts` (or extend existing test if present; check with `glob` first).
- **Steps:**
  1. Check `src/app/api/projects/[id]/work-orders/[woId]/bills/route.ts` (around L30) to match repository style.
  2. Import `requireVendor` from `@/lib/authz` and `NotFoundError` / `badRequest` from `@/lib/not-found-error` / `@/lib/api-response`.
  3. Before `prisma.workOrder.create(...)` in `POST` (after `await requireWorkspace(userId, params.id)`):
     - If `body.jobId && body.maintenanceRequestId`, return `badRequest('Provide either jobId or maintenanceRequestId, not both.')`.
     - If `body.vendorId`, call `await requireVendor(userId, body.vendorId)`.
     - If `body.jobId`, run:
       ```ts
       const job = await prisma.job.findFirst({
         where: { id: body.jobId, clientProfile: { workspace: { id: params.id, userId } } },
         select: { id: true },
       })
       if (!job) throw new NotFoundError('Job not found')
       ```
     - If `body.maintenanceRequestId`, run:
       ```ts
       const req = await prisma.maintenanceRequest.findFirst({
         where: { id: body.maintenanceRequestId, unit: { propertyProfile: { workspace: { id: params.id, userId } } } },
         select: { id: true },
       })
       if (!req) throw new NotFoundError('Maintenance request not found')
       ```
  4. Do **not** change `status: body.vendorId ? 'ASSIGNED' : 'OPEN'`.
  5. Note: `CLAUDE.md` confirms both `jobId` and `maintenanceRequestId` may be `null` for workspace-level work orders — do **not** require one of them.
  6. Add tests covering:
     - Foreign `vendorId` → 404
     - Foreign `jobId` → 404
     - Foreign `maintenanceRequestId` → 404
     - Both `jobId` and `maintenanceRequestId` set → 400
     - Valid owned IDs → 201
     - Neither `jobId` nor `maintenanceRequestId` set → 201
- **Verify:** `npx tsc --noEmit && pnpm test`
- **Done when:** All 6 test cases pass and no unrelated file changed.

### Task 1.2 — Gate `accountingRole` in MCP `update_project` behind `CLOSE_VELOCITY_ENABLED`
- **Why:** REST `PATCH /api/projects/[id]` (`src/app/api/projects/[id]/route.ts:95`) returns 404 when `accountingRole !== undefined && !closeVelocityEnabled()`. MCP `update_project` (`src/lib/mcp/finance-tools.ts:353-355`) writes `changes` directly with no flag check.
- **STOP GATE:** Before editing, confirm with the owner whether `CLOSE_VELOCITY_ENABLED` is set in Fly production (`fly secrets list` or Fly dashboard — **do not print secret values**). If it is **unset** in prod AND the owner expects `update_project` to keep changing `accountingRole`, **STOP AND ASK** before gating it.
- **Files to edit:**
  - `src/lib/mcp/finance-tools.ts` (L353–355)
  - `src/lib/mcp/finance.test.ts` (check L2071–2095 — existing test expects `accountingRole` change without stubbing env)
- **Steps:**
  1. In `edit('update_project', ...)` handler:
     ```ts
     if (changes.accountingRole !== undefined && !closeVelocityEnabled()) {
       throw new FinanceInputError('Changing accountingRole is not enabled.')
     }
     ```
  2. Update the test at `src/lib/mcp/finance.test.ts` near L2084:
     - Verify `accountingRole` update **fails** when `CLOSE_VELOCITY_ENABLED` is unset.
     - Verify `accountingRole` update **succeeds** when `CLOSE_VELOCITY_ENABLED=1` (use `vi.stubEnv` matching nearby tests, and restore in `afterEach`).
     - Verify `name` / `isActive` updates still succeed with `CLOSE_VELOCITY_ENABLED` unset.
- **Verify:** `pnpm vitest run src/lib/mcp/finance.test.ts && npx tsc --noEmit`
- **Done when:** REST and MCP enforce the same flag for `accountingRole`.

### Task 1.3 — Fix `buildFinanceExport` split-filter bug & clarify `projectId: null`
- **Why:** `financeExportWhere` (`src/lib/mcp/finance-report.ts:171-176`) filters on the parent `Transaction.workspaceId`, then `buildFinanceExport` (L326–332) expands all split lines. Because split parents clear `workspaceId = null` (`src/lib/ledger/splits.ts:145`):
  - `projectId: null` pulls in split transactions and emits their **assigned** split lines.
  - `projectId: '<id>'` misses split lines assigned to `'<id>'`.
- **Target contract:** Match `summarize_transactions` (`src/lib/mcp/finance-tools.ts:613-638`):
  - When `scope.projectId !== undefined`, filter **at the ledger-line level** using `ledgerLineScopeWhere({ projectId: scope.projectId })`.
  - After expanding `row.splits` into `lineSources`, filter `lineSources` to only lines matching `scope.projectId` (using `line.project?.id ?? null === scope.projectId`).
- **Files to edit:**
  - `src/lib/mcp/finance-report.ts` (L171–182, L326–354)
  - `src/lib/mcp/finance-tools.ts` (L650 description only — change `"physically unassigned transactions"` to `"unassigned ledger lines (split lines match their own assignment)"` and check L162 so `list_transactions` explicitly states `"parent-level assignment only"` vs `summarize_transactions` `"ledger-line level"`).
  - `src/lib/mcp/finance-report.test.ts` (add split-fixture tests — currently mocks empty results around L309–332).
- **Steps:**
  1. Import `ledgerLineScopeWhere` from `./finance-data` in `src/lib/mcp/finance-report.ts`.
  2. In `financeExportWhere`:
     - Keep `accountId`, `date`, and `financeTransactionWhere(userId)`.
     - Replace `...(scope.projectId !== undefined ? { workspaceId: scope.projectId } : {})` with `AND: ledgerLineScopeWhere({ projectId: scope.projectId })` (only when `scope.projectId !== undefined`).
     - **Important:** Do not combine `workspace: { userId }` on the parent when filtering splits — ownership of each split line's workspace is already masked at L330 (`split.workspace?.userId === userId ? split.workspace : null`). For `typeof scope.projectId === 'string'`, verify ownership upfront (reuse `requireOwnedProject` from `./finance-data` if not already called in `buildFinanceExport` — read lines 280–315 of `finance-report.ts` first!).
  3. In `buildFinanceExport` (after building `lineSources` at L326–332), add:
     ```ts
     const filteredLines = scope.projectId === undefined
       ? lineSources
       : lineSources.filter(line => (line.project?.id ?? null) === scope.projectId)
     ```
     Map over `filteredLines` instead of `lineSources`.
  4. Add tests in `src/lib/mcp/finance-report.test.ts`:
     - Transaction with `parent.workspaceId = null` and 2 splits (`projA` + `projB`):
       - `projectId: 'projA'` → emits **only** the `projA` line.
       - `projectId: null` → emits **neither** line (returns empty).
       - `projectId: undefined` → emits **both** lines.
     - Unsplit transaction with `workspaceId = null`:
       - `projectId: null` → emits that transaction line.
     - Transaction with `parent.workspaceId = null` and 2 splits (`projA` + `null`):
       - `projectId: null` → emits **only** the unassigned split line.
  5. Verify `buildFinanceExport` totals match `summarize_transactions` on the same fixture.
- **Verify:** `pnpm vitest run src/lib/mcp/finance-report.test.ts src/lib/mcp/finance.test.ts && npx tsc --noEmit`
- **Done when:** Export, XLSX download (`/api/finance/accountant-export`), and `summarize_transactions` agree on split fixtures.

### Task 1.4 — Delete dead auth traps & dead UI component
- **Files to edit / delete:**
  - `src/lib/authz.ts` (L67–81: `requireJob`, `requireLease`; also check L59–65: `requireWorkOrder`).
  - `src/components/projects/project-select.tsx` (entire file).
- **Steps:**
  1. Run grep first to confirm **zero** imports:
     ```bash
     rg "requireJob|requireLease|requireWorkOrder" src/
     rg "project-select|ProjectSelect" src/
     ```
  2. Ignore same-named **local** functions inside `src/lib/mcp/studio-data.ts`, `src/lib/mcp/obligations-data.ts`, `src/lib/deposits/service.ts` — only verify nothing **imports** them from `@/lib/authz`.
  3. Delete `requireJob` and `requireLease` from `src/lib/authz.ts`. (Keep `requireWorkOrder` ONLY if Task 1.1 or a caller uses it; otherwise delete it too.)
  4. Delete `src/components/projects/project-select.tsx`.
- **Verify:** `npx tsc --noEmit && pnpm test && pnpm lint`
- **Done when:** Zero unused imports, typecheck/tests/lint pass.

### Task 1.5 — Fix user-facing vocabulary leaks
- **Files to edit (small targeted edits only):**
  1. `src/components/projects/work-order-row.tsx:217` — change `"No unlinked transactions in this workspace."` → `"No unlinked transactions for this item."` (or use `entitySingular` if passed as prop; do not add new props unless trivial).
  2. `src/components/receipts/receipts-page-client.tsx:354,389,493` — change hardcoded `"Client:"`, `"Client"`, `"Unassign client"` to neutral `"Assigned to:"` / `"Assigned to"` / `"Unassign"` (or pass `assignmentLabel` from `src/lib/terminology.ts` if businessType is already available on that page).
  3. Check these files and replace hardcoded `"Property"` / `"property"` over unfiltered lists with `"Assigned to"` / neutral wording (do **not** change `debt-form.tsx:85`, which is genuinely PROPERTY-filtered):
     - `src/components/mileage/mileage-client.tsx` (L105–107, 138, 163)
     - `src/components/mileage/mileage-form.tsx` (L61)
     - `src/components/fixed-assets/asset-form.tsx` (L83)
     - `src/components/fixed-assets/promote-convert-panels.tsx` (L91, 156)
     - `src/components/fixed-assets/fixed-assets-client.tsx` (L175)
     - `src/components/tax-close/tax-close-client.tsx` (L77–79)
     - `src/components/financial-statements/balance-item-form.tsx` (L75–78)
- **Verify:** `npx tsc --noEmit && pnpm test && pnpm lint`
- **Done when:** User-facing strings no longer say `"workspace"` or hardcode `"Client"`/`"Property"` over mixed-type lists.

### Task 1.6 — Fix contradicting docs (mark Current vs Target clearly)
- **Files to edit:**
  - `docs/proposals/assignment-experience.md:25` — clarify that today Prisma still uses `Workspace`/`workspaceId`, and `docs/specs/sdd-project-canonicalization.md` tracks the convergence to `Project`/`projectId`.
  - `HANDOVER.md:7-11` — note that Stage B M1–M5 verification is archived in `docs/archive/stage-b.md` (do not delete history; just fix stale "M2 partial" status).
  - `docs/README.md` — add one link to `docs/specs/sdd-project-canonicalization.md`.
- **Verify:** Read diff; ensure zero code files touched.

---

## 4. Phase 2 — Data Structure Hardening *(DB Migrations)*

**Prerequisite:** Phase 1 merged or independent. **Owner approval required** before running **any** SQL against production.

### Task 2.1 — Run Read-Only Prod Orphan Audit *(No writes!)*
- **Why:** If even 1 row in prod references a nonexistent `"Project"."id"`, adding a FK constraint will **fail the migration**.
- **STOP GATE:** If the user has not run this against prod and provided the output, **DO NOT** apply any FK migration to prod.
- **Exact command** (Node + `@neondatabase/serverless`; never `psql`):

```bash
DIRECT_URL="<prod-direct-url>" node << 'EOF'
const { neon } = require('@neondatabase/serverless');
const sql = neon(process.env.DIRECT_URL);

const checks = [
  ['SecurityDepositEvent', 'projectId'],
  ['TaxClose', 'projectId'],
  ['AllocationLine', 'projectId'],
  ['Debt', 'projectId'],
  ['DebtPaymentRule', 'projectId'],
  ['EscrowEntry', 'projectId'],
  ['BalanceItem', 'projectId'],
  ['FixedAsset', 'projectId'],
  ['MileageTrip', 'projectId'],
  ['RuleSuggestion', 'workspaceId'],
];

(async () => {
  for (const [table, col] of checks) {
    const rows = await sql.unsafe(`
      SELECT count(*)::int AS orphans
      FROM "${table}" t
      LEFT JOIN "Project" p ON p."id" = t."${col}"
      WHERE t."${col}" IS NOT NULL AND p."id" IS NULL
    `);
    console.log(`${table}.${col}: ${rows[0].orphans} orphan(s)`);
  }

  // Array column checks
  const arrayChecks = [
    ['OverheadProrationPolicy', 'targetWorkspaceIds'],
    ['FinancialStatementSet', 'personalWorkspaceIds'],
  ];
  for (const [table, col] of arrayChecks) {
    const rows = await sql.unsafe(`
      SELECT count(*)::int AS orphans
      FROM "${table}" t, unnest(t."${col}") AS ref_id
      LEFT JOIN "Project" p ON p."id" = ref_id
      WHERE p."id" IS NULL
    `);
    console.log(`${table}.${col} (array elems): ${rows[0].orphans} orphan(s)`);
  }

  const derived = await sql`
    SELECT count(*)::int AS orphans
    FROM "AllocationSet" a
    LEFT JOIN "Project" p ON p."id" = a."derivedWorkspaceId"
    WHERE a."derivedWorkspaceId" IS NOT NULL AND p."id" IS NULL
  `;
  console.log(`AllocationSet.derivedWorkspaceId: ${derived[0].orphans} orphan(s)`);
})();
EOF
```

- **Note:** If `@neondatabase/serverless`'s `sql.unsafe` is unavailable in the installed version, use plain explicit tagged template queries (one `sql` call per table) instead — do **not** install packages just to run the audit.
- **Decision rule:**
  - `0 orphans` everywhere → safe to proceed to Task 2.2.
  - `> 0 orphans` on any table → **STOP AND ASK**. Owner must inspect those rows and choose: reassign to valid project, set `NULL` (nullable cols only), or delete corrupt row.

### Task 2.2 — Add FKs + Missing Indexes on the 10 Loose Scalar Tables
- **Policy table (DO NOT deviate without owner approval):**

| Table | DB Column | Nullable? | `ON DELETE` | Missing index to add? |
|---|---|---|---|---|
| `SecurityDepositEvent` | `"projectId"` | NOT NULL | `RESTRICT` | No (has `[userId, projectId, date]`) |
| `TaxClose` | `"projectId"` | nullable | `RESTRICT` | No (has `[projectId]`) |
| `AllocationLine` | `"projectId"` | nullable | `RESTRICT` | **Yes:** `("projectId")` |
| `Debt` | `"projectId"` | nullable | `SET NULL` | **Yes:** `("projectId")` |
| `DebtPaymentRule` | `"projectId"` | nullable | `SET NULL` | **Yes:** `("projectId")` |
| `EscrowEntry` | `"projectId"` | nullable | `RESTRICT` | No (has `[projectId, date]`) |
| `BalanceItem` | `"projectId"` | nullable | `SET NULL` | **Yes:** `("projectId")` |
| `FixedAsset` | `"projectId"` | nullable | `RESTRICT` | No (has `[userId, projectId]`) |
| `MileageTrip` | `"projectId"` | nullable | `SET NULL` | No (has `[projectId]`) |
| `RuleSuggestion` | `"workspaceId"` *(renamed in 2.3)* | nullable | `SET NULL` | **Yes:** `("workspaceId")` |

- **How to ship safely:**
  1. Create a **tracked Prisma migration** under `prisma/migrations/<timestamp>_add_project_fks/migration.sql` (follow `docs/migrations.md` — check naming format of existing folders first).
  2. For production safety (avoiding long write locks), write FK additions in two statements inside the migration (or separate validate step if Prisma allows; verify on disposable Postgres first):
     ```sql
     ALTER TABLE "SecurityDepositEvent"
       ADD CONSTRAINT "SecurityDepositEvent_projectId_fkey"
       FOREIGN KEY ("projectId") REFERENCES "Project"("id")
       ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
     ALTER TABLE "SecurityDepositEvent"
       VALIDATE CONSTRAINT "SecurityDepositEvent_projectId_fkey";
     ```
  3. Add the 5 missing indexes (`CREATE INDEX IF NOT EXISTS "<Table>_<col>_idx" ON "<Table>"("<col>");`).
  4. Update `prisma/schema.prisma` to add matching relation fields + `@@index` declarations on those 10 models (and back-relations on `Workspace`, soon `Project`).
  5. **Do not** run `db:migrate:deploy` on prod from an agent session without explicit owner approval.
- **Verify (on disposable Postgres):**
  1. `DIRECT_URL="<disposable-pg>" pnpm db:migrate:deploy`
  2. `DIRECT_URL="<disposable-pg>" pnpm db:guards`
  3. `DIRECT_URL="<disposable-pg>" pnpm validate:sql`
  4. Run `pnpm test:ledger-postgres`, `pnpm test:property-postgres`, `pnpm test:financial-statements-postgres`, `pnpm test:debt-splits-postgres`.
  5. `npx tsc --noEmit && pnpm test`

### Task 2.3 — Rename the 4 Oddball DB Columns + 3 Array/Derived Columns + `LedgerLine` View
Columns to rename to `"projectId"` / `project*` naming:
- `TimeEntry`: `"workspaceId"` → `"projectId"`
- `Receipt`: `"workspaceId"` → `"projectId"`
- `WorkOrder`: `"workspaceId"` → `"projectId"`
- `RuleSuggestion`: `"workspaceId"` → `"projectId"` (keep `"workspaceName"` for now or plan separate deprecation — do **not** drop `"workspaceName"` in this task)
- `OverheadProrationPolicy`: `"targetWorkspaceIds"` → `"targetProjectIds"`
- `AllocationSet`: `"derivedWorkspaceId"` → `"derivedProjectId"`
- `FinancialStatementSet`: `"personalWorkspaceIds"` → `"personalProjectIds"`
- View `docs/sql/ledger-line-view.sql`: lines 31 & 47 change `AS "workspaceId"` → `AS "projectId"`

**STOP GATE — Choose deployment strategy with owner BEFORE editing:**
- **Option A (Simple — brief maintenance window):**
  - Acceptable if 1–2 minutes of downtime is fine for this app.
  - One tracked migration does `ALTER TABLE ... RENAME COLUMN ...`.
  - Update `prisma/schema.prisma` (temporary `@map` removed or added), `docs/sql/ledger-line-view.sql`, and raw SQL consumers (e.g., `src/app/api/pivot/route.ts:99-107` — verify with `rg '"workspaceId"' src/ docs/sql/`).
  - Deploy flow: pause writes/scale down → `db:migrate:deploy` → `db:guards` → deploy new app.
- **Option B (Zero-downtime — Expand / Dual-Write / Contract):**
  - Use **3 separate deploys** if zero downtime is required:
    1. **Expand migration:** add `"projectId"` (nullable initially for NOT NULL cols), backfill `"projectId" = "workspaceId"`, install BEFORE INSERT/UPDATE sync trigger keeping both columns equal.
    2. **App deploy:** update Prisma `@map("projectId")` + `docs/sql/ledger-line-view.sql` (exposing `"projectId"` — check all consumers!) + raw SQL queries to use `"projectId"`. Wait until all old containers stop.
    3. **Contract migration:** set `NOT NULL` where required, drop old `"workspaceId"` column, drop old FK/index, add new FK/index, drop sync trigger.
- **Do NOT** mix Option A and Option B. Pick one with the owner and follow every step.
- **Verify:**
  - `rg 'workspaceId' docs/sql/` → **0 hits** (after final step).
  - `DIRECT_URL="<disposable-pg>" pnpm db:migrate:deploy`
  - `DIRECT_URL="<disposable-pg>" pnpm db:guards`
  - `DIRECT_URL="<disposable-pg>" pnpm validate:sql`
  - Run all relevant `pnpm test:*-postgres` suites + `pnpm test` + `npx tsc --noEmit`.

---

## 5. Phase 3 — Revert Prisma `Workspace` → `Project` *(Pure Code Codemod, Zero DB Migration)*

**Prerequisite:** Phase 2 Task 2.3 complete (ideal — zero `@map` left) **OR** run earlier keeping temporary `@map("workspaceId")` on the 4 oddball columns. **Do NOT start Phase 3 while other feature branches are open** — it touches ~100+ files and will cause merge conflicts.

### Task 3.1 — Rename Prisma schema symbols (no DB change)
- **File:** `prisma/schema.prisma`
- **Steps:**
  1. `model Workspace` → `model Project` (remove `@@map("Project")`).
  2. `enum WorkspaceType` → `enum ProjectType` (remove `@@map("ProjectType")`).
  3. **Optional:** `enum WorkspaceAccountingRole` → `enum ProjectAccountingRole` **WITH `@@map("WorkspaceAccountingRole")`** so Postgres enum type is **not** changed.
  4. Rename every scalar `workspaceId` field → `projectId` (remove `@map("projectId")` on the 15 mapped fields; if Task 2.3 hasn't run yet, add `@map("workspaceId")` on the 4 oddball columns).
  5. Rename every relation field `workspace` → `project`, `workspaces` → `projects`.
  6. Run `DIRECT_URL="postgresql://x:x@localhost/x" npx prisma validate` and `npx prisma generate`.
  7. Confirm `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma` (or against disposable PG) shows **ZERO DDL diff**!
     - **STOP GATE:** If Prisma detects **any** table/column drop or rename, STOP immediately — you missed an `@map` or `@@map`.

### Task 3.2 — Codemod internal `src/` references (`prisma.workspace` → `prisma.project`, `workspaceId` → `projectId`)
- **CRITICAL RULE:** Do **NOT** rename external wire/JSON/MCP input keys in this task! Keep REST/MCP schema field names unchanged inside Task 3.2 so it stays a safe, reviewable refactor (Phase 4 changes wire contracts).
- **Order of operations (execute in this exact sequence so `tsc` guides every remaining line):**
  1. Run `npx tsc --noEmit > /tmp/tsc-errors.txt` — TypeScript will list every broken `prisma.workspace`, `Prisma.Workspace*`, `.workspace`, `.workspaceId` reference.
  2. Update `src/types/index.ts` (remove `export type Project = Workspace` alias; `Project` is now native from Prisma).
  3. Update `src/lib/authz.ts`:
     - Rename `requireWorkspace` → `requireProject` (keep export alias `export const requireWorkspace = requireProject` only if needed for a single sub-PR — prefer updating all 7 callers right away).
     - Consolidate duplicate helpers (`requireOwnedProject` in `src/lib/mcp/finance-data.ts`, `requireProject` in `studio-data.ts` & `obligations-data.ts`, `requireOwnedWorkspace` in `fixed-assets/service.ts`, `mileage/service.ts`, `debts/escrow-service.ts`, `financial-statements/service.ts`) — **optional:** if error types differ, wrap `requireProject` with a small mapper rather than altering error messages/classes.
  4. Fix every remaining `tsc` error **file by file** — do NOT run a repo-wide `sed` over JSON schemas, Zod schemas, or raw SQL strings.
  5. Pay special attention to **false positives** — do **NOT** rename:
     - `ReviewWorkspace` component (`src/components/review/review-workspace.tsx`)
     - `src/app/api/transactions/route.ts` legacy `workspaceId` alias parsing (Phase 4 handles removing aliases)
     - MCP tool input/output keys that are still `workspaceId` (Phase 4 handles them)
     - JSON keys persisted in DB rows (e.g., `RuleSuggestion.workspaceName`, `OverheadProrationPolicy.customWeights` values)
  6. Update `src/lib/assignments.ts`, `src/lib/business-type.ts`, and tests.
- **Verify:**
  1. `npx tsc --noEmit` → 0 errors.
  2. `pnpm run build:capabilities --check`
  3. `pnpm lint`
  4. `pnpm test`
  5. `DIRECT_URL="postgresql://x:x@localhost/x" pnpm build`
  6. `DIRECT_URL="<disposable-pg>" pnpm validate:sql` (if any raw SQL changed).
  7. Run Postgres integration suites for touched domains.

---

## 6. Phase 4 — API / MCP Contract Unification & CI Guardrails

### Task 4.1 — Standardize MCP tool inputs & outputs on `projectId` (two-step transition)
Affected MCP tool modules that still use `workspaceId`:
- `src/lib/mcp/ledger-splits-data.ts` (`set_transaction_splits` lines)
- `src/lib/mcp/fixed-assets-data.ts`
- `src/lib/mcp/mileage-data.ts`
- `src/lib/mcp/tax-close-data.ts`
- `src/lib/mcp/financial-statements-data.ts` (debts / balance-items)
- `src/lib/mcp/output-schemas.ts` (reconcile `splitLine` vs `splitStateLine` so both use `projectId`)

**Step A (additive, non-breaking):**
- Accept **both** `projectId` (canonical) and deprecated `workspaceId` alias on inputs; reject conflicting values (`400` / `FinanceInputError('Conflicting assignment fields.')`), matching `src/app/api/transactions/route.ts:18-23`.
- Document `projectId` as primary in tool descriptions and `docs/finance-mcp.md`.
- Mark `workspaceId` as deprecated in descriptions.

**Step B (later PR, after clients update):**
- Remove deprecated `workspaceId` aliases and emit only `projectId`.
- Resolve open decision with owner: should MCP `create_transaction` / `update_transaction` (`src/lib/mcp/finance-data.ts:210-218`) accept optional `projectId`? Document the decision (either implemented or explicitly prohibited for HITL) in `docs/finance-mcp.md`.

### Task 4.2 — Standardize REST query/body params on `projectId`
Affected REST routes/pages currently using `workspaceId` only:
- `GET /api/receipts` (`src/app/api/receipts/route.ts:12`) and `/receipts` page (`src/app/receipts/page.tsx:13,34`) + producers (`client-card.tsx:323`, `projects/[slug]/financials/page.tsx:154`)
- `GET/POST/PATCH` mileage (`src/app/api/finance/mileage/route.ts:35`, `mileage-client.tsx`)
- `GET/POST/PATCH` fixed-assets (`src/app/api/finance/fixed-assets/route.ts:32`, `asset-form.tsx`)
- `POST/PATCH` rules (`src/app/api/rules/route.ts:38`, `rules/[id]/route.ts:35`) + remove dead `UserRule.projectId` compat comment in `src/components/rules/rule-types.ts:46-48` once aligned
- `POST/PATCH` tax-close, debts, balance-items
- **Pattern:** Dual-accept on server (reject conflicts) → update internal UI callers/links to `projectId` → remove legacy `workspaceId` alias in follow-up PR.

### Task 4.3 — Add CI guardrail + lock down `CLAUDE.md`
1. Add a lightweight check (e.g., `scripts/check-project-naming.mjs` wired into `.github/workflows/ci.yml`):
   - Fail if `prisma/schema.prisma` contains `model Workspace`, `enum WorkspaceType`, or scalar field `workspaceId`.
   - Fail if any **new** file in `prisma/migrations/` or `docs/sql/` contains `"workspaceId"` or `"Workspace"`.
   - Allowlist `src/components/review/review-workspace.tsx` (unrelated UI name) and any explicit temporary transition files.
2. Update `CLAUDE.md`:
   - Remove the *"Transaction — `projectId` vs `workspaceId` field name split"* gotcha and replace with:
     > **Canonical entity name: `Project` / `projectId`.** There is no `Workspace` model or `workspaceId` column. Always use `Project` / `projectId` in Prisma, SQL, REST, and MCP. User-facing copy uses `src/lib/terminology.ts` (`Client` / `Property` / `Project`).
   - Remove the stale table-rename gotcha (`Workspace` → `"Project"`).

---

## 7. Quick-Reference Checklist (Progress Tracker)

- [ ] **Phase 1 — Bugs, dead code, copy, docs**
  - [ ] Task 1.1: `POST /api/projects/[id]/work-orders` ownership checks + tests
  - [ ] Task 1.2: Prod `CLOSE_VELOCITY_ENABLED` check + gate MCP `update_project`
  - [ ] Task 1.3: Fix `buildFinanceExport` split filtering + split-fixture tests
  - [ ] Task 1.4: Delete dead `requireJob`/`requireLease` + `project-select.tsx`
  - [ ] Task 1.5: Fix `"workspace"` and hardcoded `"Client"`/`"Property"` UI copy
  - [ ] Task 1.6: Update `assignment-experience.md`, `HANDOVER.md`, `docs/README.md`
- [ ] **Phase 2 — Data structure hardening (owner approval required for prod)**
  - [ ] Task 2.1: Run read-only prod orphan audit (Node script) → 0 orphans
  - [ ] Task 2.2: Add 10 FKs + 5 missing indexes (tracked migration, `NOT VALID` → `VALIDATE`)
  - [ ] Task 2.3: Rename 4 DB `"workspaceId"` cols + 3 array/derived cols + `LedgerLine` view (Option A or B)
- [ ] **Phase 3 — Prisma `Workspace` → `Project` codemod**
  - [ ] Task 3.1: Rename schema symbols + verify zero unexpected DDL diff
  - [ ] Task 3.2: Codemod `src/` (preserving external wire keys until Phase 4) + full test/build pass
- [ ] **Phase 4 — Wire contract unification & guardrails**
  - [ ] Task 4.1: MCP tools dual-accept `projectId` + deprecate `workspaceId` (then remove)
  - [ ] Task 4.2: REST routes + UI links migrate to `projectId` (then remove alias)
  - [ ] Task 4.3: CI naming check + update `CLAUDE.md`

</details>
