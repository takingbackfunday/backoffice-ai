# SDD: Stage C — Independent Extensions & Power-User Parity

**Product:** Backoffice · **Status:** Proposed (implementation-ready; ship each workstream behind its own gate after Stage B pilot validation) · **Date:** 2026-12-14

**Companion PRD:** [PRD: Human-in-the-Loop Financial Review & Shared-Foundation Assistant](./prd-mcp-first-hitl-assistant.md) (Rev 5)
**Prerequisites:** [Stage A SDD](../archive/sdd-stage-a-hardening.md) and [Stage B SDD](./sdd-mcp-first-hitl-assistant.md) must be shipped and validated with 3–5 pilot owners.

> **Modularity rule:** Stage C consists of **7 independent workstreams** (C1–C7). Each reuses the Stage B `src/lib/domain/` services and `/review` patterns, and each is gated by its own feature flag so it can ship and roll back independently.

---

## 0. Agent Execution Guardrails (Read Before Coding)

1. **Prisma v7 import:** Always `import { PrismaClient } from '@/generated/prisma/client'`.
2. **Adapter:** `PrismaNeon` (WebSocket) only. Never `PrismaNeonHttp`.
3. **Money:** Use `src/lib/money.ts` (`decimal.js`) for all amounts; never raw `Number()` arithmetic.
4. **Business type and assignment:** Scope by `userId` and read `UserPreference.businessType` on the server, including in jobs and MCP. Rent monitors and rental tax flows require Property; client follow-up requires Freelance. Apply Stage B's line assignments and personal exclusions. Use `projectId` in domain code and respect per-field Prisma mappings. Run `pnpm validate:sql` after any raw SQL change.
5. **Auth:** All owner routes use `authedRoute` (`role !== 'tenant'`). External MCP tools enforce OAuth scopes and owner scoping.
6. **Delegation ceiling (`HA-H8`):** Proactive monitors and saved questions **never** execute financial writes or send messages — they only surface findings into `/review`.
7. **UI rules:** `≤ 400` lines per component, `PageShell` (`contentWidth="lg"`), `PortalDropdown`, `min-h-[44px]` primary buttons, `≥ 14px` text, `page.capabilities.ts` sidecar on every `page.tsx`, and WCAG 2.2 AA (`HA-U5`: `320px` width, 200% zoom, keyboard & screen-reader labels).

---

## 1. Workstream Map & PRD Traceability

| Workstream | PRD IDs | Feature Flag | Acceptance Cases |
|---|---|---|---|
| **C1 · Proactive Monitoring & Cadence** | `HA-P1–P6`, `HA-D4` | `PROACTIVE_MONITORS_ENABLED` | `T12, T18, T24, T27` |
| **C2 · 5-Tier Statement-Interval Coverage** | `HA-F8 (full)` | `STATEMENT_INTERVAL_COVERAGE_ENABLED` | Unit + Postgres |
| **C3 · Freelancer Follow-Up (Drafts)** | `HA-C1 (C)` | `REVIEW_FREELANCER_ENABLED` | `T19-C` |
| **C4 · Personal Spending & FX Explanations** | `HA-C2` | `REVIEW_SPENDING_FX_ENABLED` | Unit + Postgres |
| **C5 · Multi-Category/Property Batching & Tax Bridge** | `HA-C3, HA-C4` | `REVIEW_BROAD_BATCH_ENABLED` | `T20-C, T25` |
| **C6 · Goal-Led Onboarding, Rich Chat Cards & Global IA** | `HA-C5, HA-U7, HA-U8, HA-U5 (AA)` | `GLOBAL_IA_V2_ENABLED` | `T23, T25` |
| **C7 · External MCP Review Parity & Provider Double** | `HA-M7, HA-M8, HA-M9` | `MCP_REVIEW_HANDOFF_ENABLED` | `T21, T22` |

---

## 2. Data Model Additions (Tracked Migration)

Add to `prisma/schema.prisma` (`pnpm prisma migrate dev --name stage_c_extensions`):

```prisma
enum MonitorType {
  RENT_CHECK
  SAVED_QUESTION
  REVIEW_CADENCE
}

enum MonitorStatus {
  ACTIVE
  PAUSED
  SNOOZED
  DISMISSED
}

model ProactiveMonitor {
  id              String        @id @default(cuid())
  userId          String
  type            MonitorType
  status          MonitorStatus @default(ACTIVE)
  config          Json          // e.g. { leaseId, accountIds } or { questionText, accountIds } or { cadence: 'MONTHLY' }
  snoozedUntil    DateTime?
  lastEvaluatedAt DateTime?
  lastFindingHash String?       // deduplicates repeat alerts across imports (HA-P2)
  createdAt       DateTime      @default(now())
  updatedAt       DateTime      @updatedAt

  findings        MonitorFinding[]

  @@index([userId, status])
}

model MonitorFinding {
  id          String           @id @default(cuid())
  monitorId   String
  monitor     ProactiveMonitor @relation(fields: [monitorId], references: [id], onDelete: Cascade)
  userId      String
  dedupKey    String           // deterministic hash of (monitorId, period, factHash)
  summary     String
  evidence    Json             // structured domain result (never raw secrets)
  dismissedAt DateTime?
  createdAt   DateTime         @default(now())

  @@unique([monitorId, dedupKey])
  @@index([userId, createdAt])
}
```

### C2 persistence prerequisite (`HA-F8` full)

C2's `source-declared` tier needs statement-header evidence that the current schema does not store: `ImportBatch` has only `{ accountId, filename, rowCount, skippedCount, createdAt }`, and `StatementPeriod` belongs to a `TaxClose`, not an upload. Add a tracked migration in this workstream, for example an additive `ReviewStatementHeader`/`ImportStatementHeader` linked to `ImportBatch` (`@@unique([importBatchId])`) or nullable columns on `ImportBatch` storing `periodStart`, `periodEnd`, `currency`, `declaredOpeningBalance`, `declaredClosingBalance`, `declaredTotals Json?`, `source ('csv' | 'xlsx' | 'pdf')`, and populate them from `processCSV`'s existing `findStatementTotals()/reconciliation` output (and Excel/PDF statement metadata) during preview/import. Absent header data means `source-declared` is unknown — never inferred from transaction dates — and the tier falls back to Stage B observed coverage.

---

## 3. Workstream Specifications

### C1 · Proactive Monitoring, Saved Questions & Review Cadence (`HA-P1–P6`)
- **Domain service (`src/lib/domain/proactive-monitors.ts`):**
  - `evaluateMonitorsForImport(userId, importBatchId)`: triggered via `BackgroundJob` (`type: 'proactive-monitor'`) after upload/import completes.
  - Calls Stage B's `getRentStatusAndCandidates()` and `getObservedCoverage()` for the monitor's selected accounts and period. An import triggers the check without expanding its scope. **Zero LLM calls** (`HA-P2`).
  - Computes `dedupKey = sha256(monitorId + period + factHash)` and upserts `MonitorFinding` so repeat imports never spam duplicate alerts (`T27`).
  - Respects `status === 'PAUSED'`, `status === 'DISMISSED'`, and `snoozedUntil > now` (`HA-P3`, `T24`).
- **API routes (`/api/monitors`, `/api/monitors/[id]`):** `GET`, `POST`, `PATCH` (pause/snooze/dismiss), `DELETE` via `authedRoute`.
- **Settings UI (`src/components/settings/monitors-panel.tsx`):** Lists active monitors, saved questions, and cadence reminders under Settings → **AI & Automation** (`HA-D4`).

### C2 · Full 5-Tier Statement-Interval Coverage (`HA-F8`)
- Extend `AccountObservedCoverage` in `src/lib/domain/observed-coverage.ts` with:
  ```ts
  export type CoverageTier = 'observed' | 'source-declared' | 'owner-confirmed' | 'reconciled' | 'mismatched'
  ```
- Cross-check the stored statement-header dates from the C2 prerequisite (`source-declared`), `StatementPeriod` reconciliation status (`reconciled` / `mismatched`, resolved through the user's `TaxClose` for that account/period), and owner confirmations (`owner-confirmed`). Missing header data must render as unknown, never as continuous coverage. Stage B callers remain backward-compatible.

### C3 · Freelancer Follow-Up Drafts (`HA-C1`, Stage C)
- **Domain service (`src/lib/domain/invoice-followup.ts`):**
  - `getInvoiceCandidateCredits(userId, invoiceId, scope)`: check the issued balance via `computeInvoiceTotals`/`deriveInvoiceStatus`. Search selected accounts and dates for unlinked positive credits. Respect client assignments; exclude other clients, personal and overhead entries. Ask about ambiguous unassigned credits once per row.
  - `buildReminderDraft(userId, invoiceId, scope)`: returns an editable draft object tagged `{ status: 'DRAFT_NOT_SENT', candidateCredits, subject, body }`. **No email is sent in Stage C** (dispatch is Stage D).
- **UI:** `src/components/review/invoice-followup-drawer.tsx` (copy-to-clipboard / save draft only).

### C4 · Personal Spending & FX Explanations (`HA-C2`)
- **Domain service (`src/lib/domain/spending-summary.ts`):**
  - Defaults to original currencies (`getPerCurrencySummary`).
  - Separates **spending** from **transfers**, **card settlements**, and **loan principal** (e.g., `$1,000` debt outflow vs `$200` interest expense using category type / `DebtPaymentSplit`).
  - When user explicitly requests FX conversion, calls `src/lib/fx.ts` and returns `{ rate, rateSource: 'ECB/Frankfurter', rateMonth }` — never silently falls back to `1:1`.

### C5 · Multi-Category/Property Batching & Tax-Close Bridge (`HA-C3`, `HA-C4`)
- **Broad batching (`src/lib/domain/broad-batch.ts`):** Extends `category-batch.ts` to allow multi-category edits, `projectId` assignments using Stage B §3.7 and optional rule preview (`dryRun: true`) — still validating `expectedVersions`, period locks, and idempotency keys (`T20-C`).
- **Tax-close bridge (`src/lib/domain/tax-close-bridge.ts`):** Links completed `FinancialReview` receipts and `AccountObservedCoverage` into `TaxClose` / `StatementPeriod` readiness checks so year-end handoff reuses already-recorded decisions (`T25`).

### C6 · Goal-Led Onboarding, Rich Chat Cards & Global IA (`HA-C5`, `HA-U7`, `HA-U8`, `HA-U5 AA`)
- **Goal-led onboarding (`src/components/onboarding/goal-picker.tsx`):** Offer goals for the saved business type: *"Check rent"* (Property), *"Follow up on an invoice"* (Freelance), *"Understand spending"* (Personal), and applicable tax preparation. Preserve the chosen type, categories, rules and assignments.
- **Rich chat cards (`src/components/chat/review-card-renderer.tsx`):** Renders validated JSON payloads from Omni tool results as read-only preview cards with deep links into `/review/[id]?item=...` (if stream is interrupted, card degrades cleanly to text + link, `T23`).
- **Global IA (`GLOBAL_IA_V2_ENABLED`):** Top-level nav groups `Review | My finances | Activity`, where `Activity` is a unified feed over `ReviewReceipt` + `MonitorFinding`.
- **WCAG 2.2 AA (`HA-U5`):** Audit `/review` and chat at `320px` width and `200%` zoom; verify focus traps, ARIA landmarks, and contrast ratios.

### C7 · External MCP Review Parity & Provider Test Double (`HA-M7`, `HA-M8`, `HA-M9`)
- **MCP tools (`src/lib/mcp/review-tools.ts`):** Register `list_reviews`, `get_review`, `get_observed_coverage`, and `get_review_receipts` calling `src/lib/domain/review-service.ts` directly with Zod `outputSchema` in `src/lib/mcp/output-schemas.ts` (`T22`). Expect to update the exact tool-list snapshots in `src/lib/mcp/finance.test.ts` and the page-to-tool inventory in `docs/mcp-product-parity.md` (+ `docs/finance-mcp.md`) in the same change.
- **Provider adapter test double (`src/lib/llm/provider-adapter.ts`):** Wrap OpenRouter calls behind a minimal `LlmProvider` interface with a deterministic `MockLlmProvider` for CI (`T21`); cover chat/tool-loop, streaming, CSV validation, PDF/receipt extraction and rules-agent paths (all currently call `src/lib/llm/openrouter.ts` directly).

---

## 4. Sequential Build Checklist (Execution-Ready)

Execute workstreams independently (each behind its own feature flag):

1. **Milestone C1 (Proactive Monitors):** Schema migration + `proactive-monitors.ts` + `/api/monitors` + `monitors-panel.tsx` + tests `T12, T18, T24, T27`.
   - **Verify:** `pnpm test src/lib/domain && pnpm validate:sql && pnpm build`
2. **Milestone C2 (5-Tier Coverage):** Extend `observed-coverage.ts` + unit/Postgres tests.
   - **Verify:** `pnpm test src/lib/domain/observed-coverage`
3. **Milestone C3 (Freelancer Follow-Up):** `invoice-followup.ts` + `invoice-followup-drawer.tsx` + test `T19-C`.
   - **Verify:** `pnpm test src/lib/domain/invoice-followup && pnpm build`
4. **Milestone C4 (Spending & FX):** `spending-summary.ts` + unit tests (transfers/principal excluded, explicit FX metadata).
   - **Verify:** `pnpm test src/lib/domain/spending-summary`
5. **Milestone C5 (Broad Batching & Tax Bridge):** `broad-batch.ts` + `tax-close-bridge.ts` + tests `T20-C, T25`.
   - **Verify:** `pnpm test src/lib/domain && pnpm validate:sql`
6. **Milestone C6 (Onboarding, Rich Cards, Global IA, WCAG AA):** UI components + `page.capabilities.ts` + Playwright `320px` & `T23` tests.
   - **Verify:** `pnpm run build:capabilities --check && pnpm lint && pnpm build`
7. **Milestone C7 (MCP Review Parity & Provider Double):** `review-tools.ts` + `output-schemas.ts` + `provider-adapter.ts` + tests `T21, T22`.
   - **Verify:** `pnpm lint && pnpm test && pnpm validate:sql && pnpm build`
