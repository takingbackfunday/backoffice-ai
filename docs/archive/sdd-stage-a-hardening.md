# SDD: Stage A — Security, Trust & Operational Hardening

**Product:** Backoffice · **Status:** Shipped in web release `v367` (`dfc9e13`, including FX refresh) · **Date:** 2026-12-15

**Companion PRD:** [PRD: Human-in-the-Loop Financial Review & Shared-Foundation Assistant](../proposals/prd-mcp-first-hitl-assistant.md) (implemented against Rev 5) · **Source baseline:** `4837c8f`

> **Purpose:** Close every P0 security, auth, silent-write, financial-math, `BackgroundJob`, period-lock, chat-UI, and operational-migration gap **before** Stage B (`/review`) begins. Execute the 6 milestones in §7 **in order**.

---

## 0. Agent Execution Guardrails (Read Before Coding)

1. **Prisma v7 import:** Always `import { PrismaClient } from '@/generated/prisma/client'` (never `@/generated/prisma`).
2. **Adapter:** `PrismaNeon` (WebSocket) only. Never `PrismaNeonHttp`.
3. **Money:** Use `src/lib/money.ts` (`decimal.js`) for all amounts; never raw `Number()` arithmetic.
4. **Existing project mapping:** Use `Project` / `projectId` in domain contracts. Prisma `Workspace` maps to `"Project"`. Check `@map` per field; `workspaceId` is `"projectId"` on transactions and profiles but `"workspaceId"` on time entries. `userId` remains the ownership key. Run `pnpm validate:sql` after any raw SQL change.
5. **Commit without pushing:** Never run `git push` unless explicitly asked.
6. **Test gate:** Do not advance to Milestone `N+1` until Milestone `N`'s verification commands pass.

---

## 1. Security & Auth Boundaries (`HA-M3`, `T10`, `T29`)

### 1.1 Fail-Close `POST /api/rent/generate` (`src/app/api/rent/generate/route.ts`)
- **Current bug (lines 8–12):** Uses `process.env.CRON_SECRET` and `if (expectedToken && ...)` — fails open when unset and uses non-constant-time `!==`.
- **Fix:**
  1. Read `const expected = process.env.INTERNAL_CRON_SECRET`. If `!expected`, return `NextResponse.json({ error: 'Cron secret not configured' }, { status: 500 })`.
  2. Read `const provided = request.headers.get('x-cron-secret') ?? ''`.
  3. Compare with `crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))` (checking equal byte length first). Return `401` on mismatch.
  4. Fix late-fee grace query (lines 126–146): remove hardcoded `graceBuffer = 5`; query all open invoices with `dueDate < today` and evaluate each lease's `lateFeeGraceDays` in TypeScript.
  5. Fix invoice number collision (line 65): append `-${crypto.randomBytes(3).toString('hex').toUpperCase()}` to `RENT-${Date.now().toString(36).toUpperCase()}`.

### 1.2 Fix Cross-Owner Tenant IDOR (`src/app/api/projects/[id]/messages/route.ts`)
- **Current bug (lines 67–97):** `POST` validates `unitId` belongs to `project.propertyProfile.units`, but fetches `prisma.tenant.findUnique({ where: { id: parsed.data.tenantId } })` with no owner/property check.
- **Fix:**
  1. Verify `tenant` belongs to `project.id` (e.g., `prisma.tenant.findFirst({ where: { id: parsed.data.tenantId, leases: { some: { unit: { propertyProfile: { workspaceId: project.id } } } } }, select: { id: true, email: true, name: true } })`).
  2. If `!tenant`, return `NextResponse.json({ error: 'Tenant not found in this property' }, { status: 404 })`.
  3. In `GET` (lines 33–35): if `unitId` is passed and `!unitIds.includes(unitId)`, return `404` instead of silently ignoring the filter.

### 1.3 Central `role !== 'tenant'` Enforcement (`src/middleware.ts`, `src/lib/api-handler.ts`, `src/app/api/finance/tax-close/_lib.ts`)

**Coverage requirement (`T29`, `HA-M3`):** The central guard must cover **all owner routes**, not only the ~52 routes using `authedRoute`. Of 243 API route files, 110 use raw `auth()` and `middleware.ts` currently returns early for every `/api/*` path; `POST /api/agent/omni` is one of those raw-auth routes and is explicitly exercised by `T29`.

- **Create `src/lib/role-guard.ts`:**
  - Export `isTenantRole(sessionClaims: unknown): boolean` checking `(sessionClaims as { metadata?: { role?: string } } | null)?.metadata?.role === 'tenant'`.
- **`src/middleware.ts`:**
  - **Do not blanket-bypass `/api/*` before the role check.** Keep the early next only for unauthenticated/public-or-token paths whose own handlers must return their own contract: `/api/webhooks/*`, `/api/auth/callback`, `/api/public/*`, `/api/health`, `/api/portal/*` (guarded by `getPortalSession`), `/api/internal/*`, `/api/rent/generate`, and uploadthing. For every other `/api/*` path: read `auth()`, and if `userId` exists and `isTenantRole(sessionClaims)` return `NextResponse.json({ error: 'Forbidden' }, { status: 403 })`; if `userId` is absent let the route handler return its JSON `401`. Never redirect API paths to sign-in.
  - **Owner pages:** for every non-public page outside `/portal(.*)` (including `/dashboard`, `/transactions`, `/tax`, `/review`, etc.), redirect a tenant session to **`/portal`** — the app has no `/tenant` route. Do not return early before the role check. Keep the existing public page routes (`/sign-in`, `/sign-up`, `/apply/*`, `/sign/*`) public; API paths follow the allowlist above.
  - Update `src/middleware.test.ts`, which currently asserts the blanket `/api/*` pass-through, to cover the new allowlist and a tenant hitting `/api/agent/omni` → `403`, pages → `/portal`.
- **`src/lib/api-handler.ts` (`authedRoute`):**
  - Read `const { userId, sessionClaims } = await auth()`.
  - Unless `opts.allowTenant === true` (default `false`), if `isTenantRole(sessionClaims)`, return `NextResponse.json({ error: 'Forbidden' }, { status: 403 })`.
  - Catch `ZodError` from `opts.paramsSchema.parse(rawParams)` and return `400` (currently falls through to `500`).
  - On malformed JSON body in `request.json()`, return `400 { error: 'Invalid JSON body' }` instead of coercing to `{}`.
- **`src/app/api/finance/tax-close/_lib.ts` (`taxCloseRoute`):**
  - Check `isTenantRole(sessionClaims)` and return `403`.
- **Defense in depth:** any raw-auth route that reads budget/sensitive data (start with `src/app/api/agent/omni/route.ts`, `src/app/api/agent/analyze/route.ts`, `src/app/api/llm/*`) should also call the role guard, and the middleware tests must prove the allowlist does not include owner APIs. MCP already checks `role !== 'tenant'` in `canUseFinance()` (`src/lib/mcp/finance-access.ts`).

---

## 2. Stop Silent Financial Writes & Fix AI Tools (`HA-M4`, `HA-M6`, `HA-F2`, `HA-F4`, `HA-F6`, `HA-H7`, `HA-D3`)

### 2.1 Downgrade Invoice Auto-Matching to Suggestions (`src/lib/invoice-matching.ts`, `src/app/api/transactions/[id]/route.ts`)
- **`src/lib/invoice-matching.ts`:**
  - In `matchTransactionToInvoices` (lines 98–101): **always** return suggestion candidates (never return `[]` to signal auto-apply). Add currency check (`tx.currency === inv.currency`) and flag memo conflicts (e.g., `/deposit/i.test(tx.description)`).
  - In `matchInvoicePayments` (lines 260–309): **delete** the `prisma.$transaction` block that auto-creates `prisma.invoicePayment` and updates `invoice.status = 'PAID'/'PARTIAL'`. Persist all matches as pending **`InvoicePaymentSuggestion`** rows only (the existing model; there is no `MatchSuggestion` model).
  - Note all three callers rely on the downgraded function: `PATCH /api/transactions/[id]`, `POST /api/transactions` (also fires `matchReceiptTransactions`), and the `invoice-matching` BackgroundJob. None may auto-post after this change; add a test that creating/importing a matching credit produces only suggestions.
- **`src/app/api/transactions/[id]/route.ts`:**
  - Delete lines 65–67 (`matchInvoicePayments(userId, [params.id]).catch(() => {})`). Project assignment must **only** assign `workspaceId`.

### 2.2 Remove Direct LLM Write Tools & Broken Math (`src/lib/agent/`)
- **`src/lib/agent/studio-tools.ts`:**
  - **Remove** `send_invoice` (lines 88–100, 356–403), `record_payment` (lines 102–117, 405–439), `send_reminder` (lines 131–143, 491–533), **and `create_invoice`** (definition ~line 60, dispatch ~line 285–345, which directly calls `prisma.invoice.create`) from `STUDIO_TOOLS` and the dispatch switch. Omni must have **zero direct financial write tools** after Stage A. `apply_invoice_edits` / `apply_quote_edits` are the HITL pending-change editor pattern (highlight + confirm/undo in the UI) and may stay; they must not write the database from the tool call.
  - Fix `get_outstanding_summary` and `list_clients`: use `computeInvoiceTotals` + `deriveInvoiceStatus` from `src/lib/invoice-status.ts` (respecting `forgivenAt`/`voidedAt` and excluding `DRAFT`/`VOID`), and group totals **by `inv.currency`**.
- **`src/lib/agent/property-tools.ts`:**
  - Fix `list_overdue_tenants` (lines 541–568): use `deriveInvoiceStatus(inv, nowUtc) === 'OVERDUE'` (excludes `DRAFT`, `VOID`, today-due, and future-due). Group balances by `inv.currency` (remove hardcoded `$`).
  - Fix `list_properties`, `get_occupancy_summary`, `get_tenant`, `get_rent_roll`, `get_tenant_balance`, `get_property_revenue`, `get_vacancy_cost` to group by currency instead of summing across currencies with hardcoded `$`.
- **`src/lib/agent/finance-tools.ts`:**
  - **Remove** `compute_runway` (lines 773–826, 1117–1128, 1169) and `get_tax_estimate` (lines 830–889, 1130–1144, 1170).
  - Update remaining read tools (`query_transactions`, `aggregate_transactions`, `get_time_series`, `get_payees`, `get_projects`, `get_tags_summary`, `search_transactions`, `compare_periods`, `detect_anomalies`, `get_recurring_payees`) to select `account.currency` and return totals grouped by currency (never sum unlike currencies).

### 2.3 Retire `GET /api/agent/analyze` (`src/app/api/agent/analyze/route.ts`)
- Replace `GET` handler with `410 Gone` (`{ error: 'Deprecated: use per-currency dashboard summaries' }`) or remove the ungrouped cross-currency summary from `src/components/dashboard/dashboard-analyzer.tsx` (line 17) and update `src/lib/ledger/aggregation-inventory.test.ts` (line 27).

### 2.4 Fix FX Fallback & Cache Invalidation (`src/lib/fx.ts`, `src/app/api/fx-rates/refresh/route.ts`)
- **`src/lib/fx.ts`:**
  - Export `clearFxRateCache(): void { rateCache.clear() }`.
  - In `lookupEurRate` (lines 80–82) and `convertAmounts` (line 121): **remove** the silent `?? 1` 1:1 fallback for unknown currencies. Return `null` (or throw a typed `MissingFxRateError(from, to, month)`) so callers display original currency instead of silently corrupting numbers.
  - Callers depend on the current `number` return type: `src/app/api/pivot/route.ts`, `src/app/api/widgets/{cashflow,kpi,networth,batch}/route.ts`, and `src/lib/widgets/data-fetcher.ts` (19 references across 6 files plus `src/lib/currency.ts`). Update each call site explicitly — missing rate shows the original currency / omits the converted widget value with a label; never a silent ratio — and add a widget/pivot test for an unseeded currency.
- **`src/app/api/fx-rates/refresh/route.ts`:**
  - Call `clearFxRateCache()` immediately after upserting `prisma.fxRate` (after line 70).

### 2.5 Stop Auto-Accepted Rules & Silent Tenant Rules (`HA-D3`)
- **`src/components/rules/rules-agent.tsx`:**
  - Delete `shouldAutoAccept` (lines 95–109) and the auto-`saveRule` branch in `es.onmessage` (lines 322–334). Every rule suggestion renders in the pending review list requiring an explicit user click to save.
- **`src/app/api/projects/[id]/tenants/route.ts`:**
  - Delete lines 79–110 (silent `Payee` + active `CategorizationRule` creation on `POST`).

---

## 3. Cash-Row Mutual Exclusion & Invoice Period Locks (`HA-H3`, `T06`, `T29`)

### 3.1 Cash-Row Mutual Exclusion (`src/lib/deposits/service.ts` + shared helper)
- Create `src/lib/cash-row-exclusivity.ts` exporting `assertCashRowUnlinked(tx, transactionId: string)`:
  - Queries in parallel inside the active `Serializable` Prisma transaction:
    1. `tx.invoicePayment.findFirst({ where: { transactionId, voidedAt: null }, select: { id: true } })`
    2. `tx.securityDepositEvent.findFirst({ where: { transactionId }, select: { id: true } })`
    3. `tx.bill.findFirst({ where: { transactionId }, select: { id: true } })`
  - If any exists, throw a conflict error (`409`, `CASH_ROW_ALREADY_LINKED`).
- Call `assertCashRowUnlinked(tx, transactionId)` in:
  - `src/lib/deposits/service.ts` `create()` (lines 117–164),
  - manual invoice payment creation routes,
  - bill-to-transaction linking routes.

### 3.2 Add `Invoice` & `InvoicePayment` to `docs/sql/period-lock-guard.sql`
- In `backoffice_guard_dated_value(table_name text, r jsonb)` (lines 50–82), add cases for:
  - `'Invoice'`: there is no `Invoice.projectId` or `Invoice.userId`. Follow the existing `src/lib/authz.ts` relationships: client profile → project, lease → unit → property profile → project, applicant → property profile → project, or tenant owner. Require one consistent owner. Date = `COALESCE((r->>'issueDate')::date, (r->>'dueDate')::date)`.
  - `'InvoicePayment'`: use `invoiceId` and the same invoice owner resolution; date = `(r->>'paidDate')::date`.
- **Field-change exemptions (do not skip this):** `backoffice_guard_dated_row()` currently exempts only `Transaction` notes/tags/updatedAt, `MileageTrip` notes/updatedAt, and `FixedAsset` name/evidence/updatedAt. Without new exemption branches, registering `Invoice` would lock-check **every** UPDATE (e.g. `recalcInvoiceStatus` changing `status`, `reminderSentAt`, `updatedAt`), blocking ordinary payment/reminder flows for a locked-period invoice. Add exemptions:
  - `'Invoice'`: check on INSERT/DELETE, or on UPDATE when any lock-relevant column changes (`issueDate`, `dueDate`, `clientProfileId`, `leaseId`, `tenantId`, `applicantId`, `currency`, `period`). Ignore status/sent/reminder/notes/updatedAt-only changes.
  - `'InvoicePayment'`: check on INSERT/DELETE, or on UPDATE when `paidDate`, `invoiceId`, `amount`, `transactionId`, or `voidedAt` changes. Ignore `notes`/`updatedAt`-only changes.
- **Transaction-safe status recalculation:** refactor `recalcInvoiceStatus(invoiceId)` in `src/lib/invoice-status.ts` to accept the active transaction client (`recalcInvoiceStatus(tx, invoiceId)`, or add a tx-aware core) — it currently uses the global `prisma`, so calling it “inside the same tx” would run outside the Serializable transaction. Also switch its overdue check to `deriveInvoiceStatus`’s UTC calendar-day comparison (`toISOString().slice(0, 10)`), not `new Date(dueDate) < new Date()`, so UI, Omni, MCP and stored status agree (`HA-F2`). Update `src/app/api/rent/generate/route.ts` and invoice payment routes to pass their tx client.
- Register `'Invoice'` and `'InvoicePayment'` in the `backoffice_period_guard` trigger loop (lines 123–142).
- Verify with `pnpm validate:sql`, a Postgres integration test attempting an `InvoicePayment` insert inside a locked period (`T29`), and a regression test that recording a payment in an open period can still update the status of an invoice whose due date falls in a locked period (no over-blocking).

---

## 4. `BackgroundJob` Atomic Claim & Stale-`RUNNING` Reaper (`T29`)

- **`src/lib/background-jobs.ts`:**
  1. **Atomic claim in `drainSingleJob(jobId)` (lines 49–53):** Replace `findUnique` + status check with an atomic `updateMany`:
     ```ts
     const claimed = await prisma.backgroundJob.updateMany({
       where: { id: jobId, status: 'PENDING', attempts: { lt: MAX_ATTEMPTS } },
       data: { status: 'RUNNING', startedAt: new Date(), attempts: { increment: 1 } },
     })
     if (claimed.count === 0) return null
     ```
     **Attempt accounting:** the claim now increments `attempts` once. Update `executeJob`’s catch block so it no longer also adds `job.attempts + 1` (today it sets an absolute incremented value) — either pass the claimed `attempts` into `executeJob` and only choose `PENDING` vs `FAILED`, or stop incrementing at claim. Never double-count.
  2. **Stale-`RUNNING` reaper in `drainPendingJobs()`:** Before claiming `PENDING` jobs, reset any job stuck in `RUNNING` for `> 10 minutes` (caused by `fly.toml` `auto_stop_machines = 'suspend'`):
     ```ts
     const staleCutoff = new Date(Date.now() - 10 * 60 * 1000)
     await prisma.backgroundJob.updateMany({
       where: { status: 'RUNNING', startedAt: { lt: staleCutoff }, attempts: { lt: MAX_ATTEMPTS } },
       data: { status: 'PENDING', startedAt: null },
     })
     await prisma.backgroundJob.updateMany({
       where: { status: 'RUNNING', startedAt: { lt: staleCutoff }, attempts: { gte: MAX_ATTEMPTS } },
       data: { status: 'FAILED', error: 'Timed out while running (machine suspended)' },
     })
     ```
  3. **Loop in `drainPendingJobs()`:** Claim up to `BATCH_LIMIT = 10` jobs per cron invocation using `FOR UPDATE SKIP LOCKED` (or sequential atomic `updateMany`) and track `{ processed, failed }` accurately by returning a boolean from `executeJob`.

---

## 5. Chat Mobile/Transcript Fixes & CSV AI Opt-In (`HA-U3`, `HA-U5`, `HA-D1`, `T13`, `T14`)

1. **`src/components/chat/chat-overlay.tsx`:**
   - Replace `w-[380px] right-6` with `w-[calc(100vw-1.5rem)] sm:w-[380px] right-3 sm:right-6` so there is zero horizontal overflow at `375px`.
   - Respect `hidden` from `useChatStore()`.
2. **`src/components/dashboard/agent-qa.tsx` & `src/stores/chat-store.ts`:**
   - Hydrate `AgentQA` visible `messages` directly from `useChatStore().turns` (so closing/reopening shows the exact `turns` sent to the server).
   - Fix `pendingMessage` `useEffect` deps (`[pendingMessage]`) and abort `esRef.current` on unmount.
   - Bump reply body text from `11px` (`text-[11px]`) to `text-sm` (`14px`).
   - Clear `useChatStore` on sign-out (`Clear` resets both UI and `turns`).
3. **CSV AI Opt-In (`src/components/upload/hooks/use-mapping-validation.ts` + Settings):**
   - Store `aiSettings: { enabled: boolean; csvMappingValidation: boolean }` in `UserPreference.data` (exposed in Settings → **AI & Automation**). Reconcile with the existing opt-in `UserPreference.data.aiRuleSuggestions` flag (`src/components/settings/ai-features-form.tsx`) rather than creating two conflicting AI enablement switches: document precedence and default both off for new and existing users.
   - In `useMappingValidation`: if `!aiSettings.enabled || !aiSettings.csvMappingValidation`, skip `POST /api/llm/validate-mapping` completely (zero rows sent to OpenRouter; manual mapping works). Add `AbortController` cleanup in `useEffect`.

---

## 6. Tracked migrations, business type, feature flags and smoke tests

1. **Tracked migrations + SQL trigger runner:**
   - Create `scripts/apply-sql-guards.mjs` that applies `docs/sql/ledger-line-view.sql`, `docs/sql/period-lock-guard.sql`, and `docs/sql/split-sum-guard.sql` idempotently against `DIRECT_URL` and verifies trigger existence. Add `"db:guards": "node scripts/apply-sql-guards.mjs"` to `package.json` and run it in `.github/workflows/ci.yml`.
   - Establish the baseline Prisma migration (`prisma/migrations/`), then ship §6.1 as an additive migration. Use `prisma migrate deploy` for tracked changes. **Noise to handle first:** the repo currently has no standard `migration.sql` baseline — `prisma/migrations/invoice-first/migrate.ts` is a custom data-migration script, not a Prisma migration directory, so move/exclude it before creating the baseline. Generate the baseline from `schema.prisma` (`prisma migrate diff --from-empty --to-schema-datamodel`), verify against a copy/read-only introspection of the live Neon schema for drift caused by manual `docs/sql/*` DDL and prior `db push` (report any difference before resolving), then mark it applied with `prisma migrate resolve --applied` on existing databases. Rehearse on an isolated/disposable Postgres first; do not run `db push` against production. Update CI’s throwaway Postgres setup to apply migrations (or keep `db push` + guards for ephemeral CI while prod expands via reviewed migrations) and document which path owns what.
2. **Feature-flag audit:**
   - Grep `process.env.*_ENABLED` across `src/`. Document each flag in `docs/feature-flags.md` as **Keep**, **Graduate (remove flag, default on)**, or **Delete (dead code)**.
3. **Playwright smoke suite (`e2e/`):**
   - Add `@playwright/test` devDependency + `playwright.config.ts` and 6 smoke tests:
     1. Sign-in / unauthenticated redirect + tenant role blocked from `/transactions` and `/api/agent/omni` (`T29`)
     2. Chat overlay at `375×812` + close/reopen transcript persistence (`T13`)
     3. CSV upload with AI disabled sends zero requests to `/api/llm/validate-mapping` (`T14`)
     4. Project assignment on `/transactions` creates zero `InvoicePayment` rows (`T01`)
     5. Dashboard loads with zero console errors.
     6. Setup, refresh on a second device and category reset preserve the chosen type (`T30`).
   - **Auth fixture plan (required before writing tests):** the app uses Clerk with no existing E2E auth. Add a documented fixture using Clerk test-mode tokens (`@clerk/testing` / testing-token flow) or a dedicated seeded test owner + tenant in a test Clerk instance, with Playwright `storageState` per role and CI secrets for the test instance (never production credentials). Provide a non-production `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`/`CLERK_SECRET_KEY` pair and seeded accounts; tests assert row effects through a test-only API or DB fixture, not by calling production write endpoints. If Clerk test auth cannot be provisioned in CI, run smoke locally/against a staging deployment and mark the gate accordingly — do not silently skip.

### 6.1 One business type per user (`HA-I1`, `T30`)

`UserPreference.userId` is already the primary key. Add one nullable `businessType BusinessType?` column to that model, with the three enum values `personal`, `property`, `freelance` matching the current setup API. No default. Null means setup or legacy resolution is pending, never a fourth mode. Accounts, projects and ledger ownership stay keyed as today.

1. **Migrate once.** Backfill compatible, explicit `data.businessType` values without reseeding categories or moving history. For missing, unknown, `both` or conflicting client/property histories, preserve access and require an owner choice before enabling type-specific writes. Never infer a type from labels, account activity or a `PERSONAL` accounting role. Compare counts, IDs and per-currency ledger totals before and after the migration on an isolated database.
2. **Set once.** `POST /api/setup/business-type` validates one value and sets it atomically with initial seeding. A retry of the same choice succeeds without seeding again; a competing different choice returns `409`. Resolving an existing owner never runs destructive category seeding. Never silently convert or hide incompatible history.
3. **One source of truth.** Serve `businessType` from the typed column in the existing preferences response. Reject changes through generic preference patches. Retire the JSON copy after readers migrate. The sidebar, category picker, dashboard, starter rules and creation wizard must not rely on stale `localStorage` or fall back to `both`. Known current sources to update together: `src/lib/terminology.ts` (still defines a `both` set and defaults null to `personal`), `src/components/layout/sidebar.tsx` (caches `localStorage['businessType']` and treats `both` as both sections), `src/components/projects/project-creation-wizard.tsx`, `src/app/categories/page.tsx`, `src/app/dashboard/page.tsx`, `src/app/api/setup/business-type/route.ts` (error text still says `"both"`), and `src/app/api/setup/reset-categories/route.ts` (currently deletes `data.businessType` at lines 37–41 — must keep the typed choice). `/api/setup/reset-categories` resets categories for the stored type, never the choice itself.
4. **Enforce on the server.** Check authenticated `userId` first. Use the saved type to allow `PROPERTY` for Property, `CLIENT` for Freelance and optional `OTHER` projects for Personal. Business users also have the existing `OTHER` accounting destinations (§3.7 of the [Stage B design](../proposals/sdd-mcp-first-hitl-assistant.md)). Apply the same checks to creation, assignments, rules, imports, splits and matching across the app, MCP and jobs. Type never grants access.
5. **Verify `T30`.** Test all three choices, concurrent setup, legacy resolution, reset, invalid project creation and attempts to override the type via preferences or browser state. Verify that migration preserves historical rows, including personal entries on business statements.

---

## 7. Sequential Build Checklist (Execution-Ready)

1. **Milestone A1 — Security & Auth (§1)**
   - Fix `src/app/api/rent/generate/route.ts`, `src/app/api/projects/[id]/messages/route.ts`, `src/lib/role-guard.ts`, `src/middleware.ts` (API allowlist + tenant 403, pages → `/portal`, update `src/middleware.test.ts`), `src/lib/api-handler.ts`, `src/app/api/finance/tax-close/_lib.ts`, and add the defense-in-depth guard to `src/app/api/agent/omni/route.ts` + the other raw-auth AI routes.
   - Add tests for `T29` (auth/IDOR/tenant role including `/api/agent/omni`) and `T10`.
   - **Verify:** `pnpm lint && pnpm test && pnpm build`
2. **Milestone A2 — Kill Silent Writes & Fix AI/FX Math (§2)**
   - Fix `invoice-matching.ts` (suggestion-only, existing `InvoicePaymentSuggestion` model), `transactions/[id]/route.ts`, `studio-tools.ts` (remove `send_invoice`, `record_payment`, `send_reminder`, **`create_invoice`**), `property-tools.ts`, `finance-tools.ts`, `agent/analyze/route.ts`, `fx.ts` + all widget/pivot callers, `fx-rates/refresh/route.ts`, `rules-agent.tsx`, `tenants/route.ts`.
   - Add tests for `T01`, `T05`, `T16`.
   - **Verify:** `pnpm lint && pnpm test`
3. **Milestone A3 — Mutual Exclusion & Period Locks (§3)**
   - Add `src/lib/cash-row-exclusivity.ts`, wire into `deposits/service.ts` + payment/bill routes, update `docs/sql/period-lock-guard.sql` (Invoice + InvoicePayment cases **and field-change exemptions**), refactor `recalcInvoiceStatus` to be tx-aware and use `deriveInvoiceStatus` UTC date-only comparison.
   - Add Postgres integration tests for `T06` (mutual exclusion), `T29` (locked-period `InvoicePayment`), and no over-blocking of status changes for open-period payments on locked-period invoices.
   - **Verify:** `pnpm test:splits-postgres && pnpm validate:sql`
4. **Milestone A4 — `BackgroundJob` Claim & Reaper (§4)**
   - Update `src/lib/background-jobs.ts` and add unit/Postgres test for concurrent drain + stale-`RUNNING` recovery (`T29`).
   - **Verify:** `pnpm test src/lib/background-jobs`
5. **Milestone A5 — Chat UI & CSV AI Opt-In (§5)**
   - Fix `chat-overlay.tsx`, `agent-qa.tsx`, `chat-store.ts`, `use-mapping-validation.ts`, and Settings → AI & Automation panel.
   - Add tests for `T13`, `T14`.
   - **Verify:** `pnpm lint && pnpm test && pnpm build`
6. **Milestone A6 — Migrations, Business Type, Flag Pruning & Playwright Smoke (§6)**
   - Add `scripts/apply-sql-guards.mjs`; move/exclude the non-standard `prisma/migrations/invoice-first/` script; create and rehearsal-verify the baseline `prisma/migrations/` against live-schema drift before resolving it applied; add the typed `UserPreference.businessType` migration and setup/reset/sidebar/terminology changes (`T30`); document the Playwright Clerk auth fixture plan; add `docs/feature-flags.md` and the `e2e/` smoke suite.
   - **Verify:** `pnpm lint && pnpm test && pnpm validate:sql && pnpm run build:capabilities --check && pnpm build` + the smoke suite under the documented Clerk test fixture.

> **Suggested execution split:** run M1–M5 as **A0** (security, silent-write, lock, job and chat fixes — independently shippable and the true P0 risk), then M6 as **A1** (migrations, business type, flags, Playwright). Plan roughly 3–4 focused engineering weeks for both halves with tests and migration rehearsal, not the “~1–2 weeks” headline.
