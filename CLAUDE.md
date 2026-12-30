# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

For architecture, data model, API routes, components, and feature entry points — see `codebase_map.md`.

## Bank-to-Books sessions

Start with the [project guide](docs/bank-to-books/README.md) and [current status](docs/bank-to-books/STATUS.md).
Read the [roadmap](docs/bank-to-books/ROADMAP.md) to select work, then only the relevant decision entries and contracts.
At closeout update status, verification and blockers; update changed requirements, decisions and designs in place.
Use the guide's short resume prompt instead of chaining handovers.

The current owner request controls scope. The workflow below, the code map, historical approvals and
runbook examples grant no permission to commit, access production, change data or ship. Do not read,
execute, copy or quote the legacy rules-agent script referenced by the code map. Keep secrets out of
prompts, arguments, logs, files and agent context. See the [documentation index](docs/README.md).

## Git Workflow

**When a commit is authorized, commit without pushing.** Never run `git push` unless the user explicitly asks. Pushing to `main` triggers a Fly.io deploy via GitHub Actions. A manual deployment also requires explicit approval.

**After pushing**, verify the deploy succeeded:
```bash
gh run list --repo takingbackfunday/backoffice-ai --limit 3
```
The top entry should show `completed / success`. Do not use `fly logs` — it streams indefinitely and blocks.

## Database Access

Use Neon PostgreSQL directly (via `DIRECT_URL`). **Never use BigQuery** — this project does not use BigQuery.

`psql` is not available. Use Node with `@neondatabase/serverless` instead:

```bash
node << 'EOF'
const { neon } = require('@neondatabase/serverless');
const sql = neon('postgresql://neondb_owner:...');
(async () => {
  const rows = await sql`SELECT id, name FROM "Project" WHERE ...`;
  console.log(JSON.stringify(rows, null, 2));
})();
EOF
```

- **Always use a heredoc (`<< 'EOF'`)** — single-quoted heredocs prevent `$` expansion in regex patterns or template literals
- **`RETURNING` clauses return `[]`** — Neon serverless silently drops returned rows from `DELETE … RETURNING`. Run a `SELECT` first to confirm, then delete
- **FK constraints** — check `information_schema.table_constraints` and delete child records before parent

## Database Credentials

Store `DATABASE_URL` (pooled) and `DIRECT_URL` (non-pooled, no `-pooler` in hostname) in `.env.local` or your secret manager — never commit live connection strings to the repository. Get the current values from the Neon dashboard.

## Commands

```bash
pnpm dev                      # Start development server (also runs build:capabilities first)
pnpm build                    # Build for production (includes prisma generate + build:capabilities)
pnpm lint                     # Run ESLint
pnpm run build:capabilities   # Regenerate src/lib/agent/site-capabilities.generated.ts from page sidecars
pnpm run build:capabilities --check  # Same, but exit non-zero if any page.tsx is missing a sidecar
node scripts/check-project-naming.mjs  # SDD 4.3 guard — fail on reintroduced Workspace/workspaceId canonical naming
pnpm db:push      # Disposable test databases only
pnpm db:migrate:deploy  # Apply tracked migrations to the intended database
pnpm db:guards    # Install and verify docs/sql objects separately
pnpm db:seed      # Seed database with initial data
pnpm db:studio    # Open Prisma Studio (DB browser)
fly deploy        # Deploy to Fly.io
fly logs          # Tail production logs
fly ssh console   # SSH into the running container
```

**DB CLI commands require `DIRECT_URL` (non-pooled connection):**
```bash
DIRECT_URL="<disposable-test-connection-string>" pnpm db:migrate:deploy
DIRECT_URL="<direct-connection-string>" pnpm prisma generate
```

Prisma CLI does not read `.env.local`. `DIRECT_URL` must be the non-pooled Neon string (no `-pooler` in hostname). `DATABASE_URL` (pooled) is used by the running app.

### Testing

```bash
pnpm test                     # Run all Vitest tests
pnpm test:watch               # Run tests in watch mode
```

Tests include colocated `*.test.ts` / `*.browser.test.tsx` suites, disposable-Postgres integration suites (`pnpm test:*-postgres`) and Playwright smoke and Review scenarios in `e2e/`. See [Playwright guidance](docs/playwright-e2e.md) for setup and `.github/workflows/ci.yml` for CI scope. Browser tests do not establish live bank or production readiness.

## Environment Variables

Required in `.env.local`:
- `DATABASE_URL` — Neon PostgreSQL pooled connection string
- `DIRECT_URL` — Neon PostgreSQL **non-pooled** string (no `-pooler`); Prisma CLI only
- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` — Clerk auth
- `NEXT_PUBLIC_CLERK_SIGN_IN_URL`, `NEXT_PUBLIC_CLERK_SIGN_UP_URL`, `NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL`, `NEXT_PUBLIC_CLERK_AFTER_SIGN_UP_URL`
- `OPENROUTER_API_KEY` — for AI features, including PDF statement OCR/extraction
- `ENCRYPTION_SECRET` — AES-256 key derivation + HMAC secret for doc upload tokens
- `UPLOADTHING_TOKEN` — file storage
- `MISTRAL_API_KEY` — **legacy/unused**: PDF statements and receipt images now run through OpenRouter (`file-parser`/vision). The remaining `src/lib/ocr/mistral.ts` module has no production callers and can be removed once the Fly secret is retired.
- `BROWSER_USE_API_KEY_US`, `BROWSER_USE_API_KEY_EU` — Browser Use Cloud API keys for the attended bank-import worker; needed on the web app for profile deletion and on the worker
- `BANK_IMPORT_ENABLED=1` — enables Fetch from bank APIs and UI
- `SOURCE_STATEMENT_CHECK_ENABLED` — separate CSV check; see [flag semantics](docs/feature-flags.md) and [dated rollout evidence](docs/bank-to-books/STATUS.md). Never infer current settings from defaults.
- `BANK_IMPORT_ENABLED_USER_IDS` — optional comma-separated Clerk ID allow-list for gradual production rollout; unset/empty allows all users
- `WORKER_WAKE_URL` — e.g. `https://backoffice-ai-worker.fly.dev/wake`; unset in local development
- `BANK_WORKER_CONCURRENCY` (default 3), `BANK_WORKER_IDLE_EXIT_MS` (default 600000; 0 disables idle exit), `BANK_WORKER_LOCAL_BROWSER=1` (local Chrome), `BANK_WORKER_HEADLESS=1`
- `BANK_IMPORT_RECORD_USER_IDS` — comma-separated Clerk IDs for calibration-only video recording; do not enable broadly
- `BANK_IMPORT_FAKEBANK=1`, `BANK_IMPORT_FAKEBANK_URL` — local fake-bank E2E only
- `RESEND_API_KEY` — transactional email; optional, skipped gracefully if absent
- `RESEND_FROM` — sender address (defaults to `Backoffice <noreply@backoffice.cv>`)
- `INBOUND_RECEIPTS_ENABLED=1` — enables email-in receipts (Checkpoint D2): forwarding alias, Resend receiving webhook + processing job, inbox panel. Default off; webhook refuses deliveries and alias/inbox APIs 404 while off
- `REVIEW_RULES_ENABLED=1` — enables Monthly Review Release 3 "rules in Review": the read-only existing-rule check before a category pick and opt-in save-for-future-imports rule offers after a category apply. Default off; new routes 404 while off and `reviewDetail.features.rules` is false (also requires `REVIEW_PILOT_ENABLED`)
- `RESEND_INBOUND_WEBHOOK_SECRET` — Svix signing secret for `POST /api/webhooks/inbound-receipt` (Resend receiving); required when `INBOUND_RECEIPTS_ENABLED=1`
- `NEXT_PUBLIC_APP_URL` — public base URL for email links (defaults to `https://backoffice.cv`)
- `AGENT_DAILY_TOKEN_CAP` — per-user daily AI token budget (default: 500,000). Tracked via `AgentUsage` model; agents return a friendly 429-style error when exceeded.
- `TAVILY_API_KEY` — web search for the audacious quote generator and omni agent. Get one at https://tavily.com (free tier: 1000 req/mo).
- `INTERNAL_CRON_SECRET` — shared secret for internal sweep/drain endpoints (e.g. `POST /api/internal/sweep-overdue`, `POST /api/internal/drain-jobs`). Must match the `x-cron-secret` header sent by the GitHub Actions cron workflow.

## Known Gotchas

### Prisma v7 import path
Entry point is `client.ts`, not `index.ts`:
```ts
import { PrismaClient } from '@/generated/prisma/client'
// NOT: '@/generated/prisma'
```

### Prisma adapter — use PrismaNeon, never PrismaNeonHttp
`PrismaNeon` (WebSocket) supports `$transaction`. `PrismaNeonHttp` does not — it breaks on any `$transaction` call including nested writes. `pg`/`adapter-pg` are not installed.

### Decimal at the core, numbers at the edge
All money arithmetic uses `decimal.js` via the `src/lib/money.ts` module. Prisma `Decimal` values stay as `Decimal` until the final serialization boundary, where `toDisplay()` is the only sanctioned escape hatch. Never do `Number(quantity) * Number(unitPrice)` — use `lineTotal(qty, unitPrice)` or the `money()` constructor. See `src/lib/money.ts` for the full API: `money`, `sum`, `lineTotal`, `gte`, `gt`, `lte`, `lt`, `eq`, `sub`, `add`, `mul`, `div`, `abs`, `toCents`, `toDisplay`, `isClose`, `fmtMoney`, `computeInvoiceTotals`.

### Invoice matching — pure logic extracted
`src/lib/invoice-matching.ts` exports `matchTransactionToInvoices()` — a pure function with no Prisma I/O. All matching/scoring logic lives there and is unit-tested. `matchInvoicePayments()` is the Prisma-wired wrapper that calls it. If you change matching behavior, update the pure function and its tests, not the I/O wrapper.

### Neon timezone mangling for `timestamptz`
Neon serialises `timestamptz` in UTC+1 in production. JS `Date` from those strings is 1 hour off. Use `$queryRaw` with `to_char(col AT TIME ZONE 'UTC', 'YYYY-MM-DD')` instead of JS Date math. Similarly, strip bare datetime strings to `YYYY-MM-DD` before `new Date()` in `csv-processor.ts`.

### Amount parsing — always use `parseAmount` from csv-processor
`parseAmount(raw, inverted)` is the shared, format-aware amount parser. It lives in `src/lib/amount.ts` and is re-exported from `src/lib/csv-processor.ts`, so `import { parseAmount } from '@/lib/csv-processor'` still works. Never parse user- or LLM-supplied amounts with bare `parseFloat`/`Number()` or a plain comma-strip — that silently corrupts European decimals (`12,50` → `1250`, `1.234,56` → `1.234`). Rules: when both `,` and `.` are present the rightmost is the decimal separator; a lone comma is a decimal comma unless it groups exactly 3 digits (`1,234`); multiple dots are European thousands. Handles `$ € £`, apostrophe grouping, parenthesised and trailing-minus (German Soll) negatives. Also used by `parseStatementRows` for LLM string amounts.

### CSV ingestion — structure detection runs before `processCSV`
`src/lib/csv-structure.ts` `analyzeCsv()` is the single source of truth for how a bank CSV is laid out: it sniffs the delimiter, detects the real header row (skipping Chase/BofA-style summary preambles and blank rows), and falls back to synthesised `Column N` headers for headerless files. `processCSV` consumes it and resolves mapped columns by header *index* — never re-parse headers with papaparse in upload components; use `analyzeCsv` there too so the UI sees the same columns the server does.

### Excel ingestion — sheets become CSV before the pipeline
`.xlsx`/`.xls` files are parsed **client-side** in the dropzone via SheetJS (`xlsx`), dynamically imported so it stays out of the main bundle. `src/lib/excel.ts` lists non-empty sheets (`listExcelSheets`) and converts a chosen sheet to CSV text (`excelSheetToCsv`, using formatted cell text — never raw Excel serial numbers). Single-sheet workbooks convert immediately; multi-sheet ones pause in the dropzone until the user picks a sheet. The resulting CSV text goes through the normal `analyzeCsv` → `processCSV` pipeline unchanged, and the `UploadFile.source` is `'excel'` (a valid `ImportProfile.source` alongside `'csv'`/`'pdf'`).

Real bank exports are messy in three recurring ways, all handled:
1. **Preambles** — the summary block above the header. Before detection, `Description,,Summary Amt.` was mistaken for the header, columns got renamed (`_1`, `_2`…), and prose rows like `Beginning balance as of 01/01/2026` were silently imported with invented dates.
2. **Unquoted delimiters in memos** — an unquoted comma in a Zelle memo splits the description into extra fields and shifts Amount/Balance right. `repairRow()` re-joins them, but only when **exactly one plausible** repair exists; ambiguous rows are flagged, never guessed. Rows with a genuinely *empty* typed column (e.g. a beginning-balance marker) are deliberately not repaired.
3. **Statement reconciliation** — `findStatementTotals()` reads declared "Total credits/debits" from the preamble and `processCSV` returns `reconciliation`; `/api/upload` surfaces it so the UI can warn when parsed totals don't match the statement's own summary.

Split debit/credit imports use `amountMode: 'split'` with `debitCol` / `creditCol`. `resolveSplitAmount()` parses each side with `parseAmount`, then selects and signs the one non-zero side; it never adds or subtracts amounts, and two populated sides are rejected rather than guessed. Existing profiles without `amountMode` stay in single-column mode, and duplicate hashes use only the final signed amount.

**Never use the native `Date` parser on CSV cell values in auto mode.** V8 scrapes month-name substrings out of prose (`new Date('junk-0')` → Jun 2000, `new Date('Row 0')` → Jan 2000). Auto mode uses `parseDateStructured` only; `parseDateFallback` (which includes native `Date`) is reserved for legacy unrecognised explicit format ids. With a detected format, a stray row in *another known* format is still rescued via the structured fallback (e.g. one ISO datetime among DD.MM.YYYY rows).

Row numbers in parse errors are 1-based indexes within the **data rows** (after the header), not file line numbers. The error list caps at 20 entries and appends an overflow note.

### PDF statement extraction — parse errors ≠ empty results
`parseStatementRows` throws `StatementParseError` on malformed/truncated LLM JSON; a valid response with no usable transactions returns `[]` (route answers 400 "No transactions found"). `/api/upload/pdf` sends the PDF to OpenRouter with the `file-parser` plugin using the `mistral-ocr` engine, then extracts rows with the statement model; OpenRouter's own Mistral credentials do the OCR, so this path does not depend on `MISTRAL_API_KEY`. Receipt uploads use `openrouterImageChat` to read the image and return structured receipt JSON in one vision call; failed receipts retry from the stored thumbnail, and legacy retries can still reuse stored `ocrMarkdown`. The PDF route's catch-all appends the underlying cause (OpenRouter status codes) to the client-visible error — don't collapse these back into a generic "extraction failed" message.

### Job model — no `isActive` field
Use `{ status: 'ACTIVE' }`, not `{ isActive: true }`.

### Schema drift — tracked migrations before deploying new models
Follow [migration ownership](docs/migrations.md) and the [Bank-to-Books stop rules](docs/source-statement-roles.md#bank-to-books-stop-rules). Production schema changes need owner approval; never use `db push` against production. The Fly web deployment does not apply the migrations.

### Fly.io — NEXT_PUBLIC_* vars are build-time
Add to both `fly.toml` `[build.args]` and the Dockerfile `ARG`/`ENV` declarations.

### Fly.io — prisma generate needs DIRECT_URL
`pnpm build` runs `prisma generate` first. If `DIRECT_URL` is absent, pass a dummy value:
```bash
DIRECT_URL="postgresql://x:x@localhost/x" pnpm build
```

### Fly.io — GitHub Actions deploy token
Store `FLY_API_TOKEN` as a **repository secret** (not environment secret) at `Settings → Secrets → Actions`.

### Fly.io — Docker uses pnpm pinned to 10.32.1
The `Dockerfile` uses `corepack prepare pnpm@10.32.1 --activate`. Do not change this to `@latest` — pnpm v11 crashes on Node 20 with `ERR_UNKNOWN_BUILTIN_MODULE`. When upgrading pnpm locally, update the pin in the Dockerfile to match.

### Uploadthing maxFileSize must be power-of-2
Valid: `"1MB"`, `"2MB"`, `"4MB"`, `"8MB"`, `"16MB"`. `"10MB"` causes a TypeScript build error.

### Invoice SSE pattern — token events carry full text, not delta
`token` events contain the full extracted text so far. Client sets message text directly, not appends.

### isTaxLine on InvoiceLineItem
Tax is a regular `InvoiceLineItem` with `isTaxLine: true`. Always include `isTaxLine` when serializing invoices from server components.

### Document upload token is single-use
`ApplicantDocument.uploadToken` is nulled after upload. A second attempt returns `400 Invalid token`.

### Raw SQL — validate against the schema, don't trust Prisma field names
Raw SQL (`$queryRaw`/`$executeRaw`) bypasses Prisma's type-checking, so identifier bugs reach production untouched by `tsc`, ESLint, and `pnpm build`. Traps:
1. **Canonical names match everywhere:** Prisma `Project`/`projectId` = Postgres `"Project"`/`"projectId"` — no `@map`/`@@map` rename. Legacy DB exceptions only: `ProjectAccountingRole` maps to `"WorkspaceAccountingRole"`, and stored `RuleSuggestion.workspaceName`.
2. **Unquoted camelCase:** Postgres folds unquoted identifiers to lowercase, so `dueDate` becomes `duedate` (→ `42703`). Always double-quote camelCase columns: `i."dueDate"`. Also note `dueDate`/`issueDate` are `timestamp`, not `date`: `CURRENT_DATE - ts` yields an *interval*, so cast (`ts::date`) before integer comparisons.

**Guard:** `pnpm validate:sql` (needs a real `DIRECT_URL`) extracts every raw query in `src/` and `EXPLAIN`s it against the live schema, failing on undefined column/table/operator. CI runs it against a throwaway Postgres seeded via `prisma db push` (see `.github/workflows/ci.yml` + `scripts/validate-sql.mjs`). Run it locally before deploying any raw-SQL change instead of discovering the next broken query one deploy at a time.

### Transaction — canonical `Project` / `projectId` (Phase 4 additive aliases)
**Canonical entity name: `Project` / `projectId`.** There is no `Workspace` model or `workspaceId` column. Always use `Project` / `projectId` in Prisma, SQL, REST, and MCP. User-facing copy uses `src/lib/terminology.ts` (`Client` / `Property` / `Project`).
- REST/MCP dual-accept `workspaceId` alongside `projectId` (see `src/lib/project-aliases.ts`, `src/lib/project-fields.ts`); conflicting values are rejected (`Conflicting assignment fields.`). Some responses still dual-emit legacy mirrors — preserve those, but new code/clients use `projectId` only. `node scripts/check-project-naming.mjs` guards canonical naming (SDD 4.3).
- Use `projectId` for manual POST, inline PATCH and import. Omission leaves an existing assignment alone; explicit `null` clears it. An omitted import assignment can come from a revalidated active rule. MCP `create_transaction` and `update_transaction` prohibit both spellings; use reviewed changes for assignment.
- Preserve historical JSON and request hashes. `scripts/project-naming-allowlist.json` caps existing legacy tokens per file; reduce counts as aliases retire. Review exceptions individually rather than regenerating the baseline.
- Use `src/lib/assignments.ts` and `src/lib/business-type.ts` for assignment eligibility. `PERSONAL` and `SHARED_OVERHEAD` are accounting roles, not names or `isDefault` flags. See `docs/proposals/assignment-experience.md`.

### React Hooks — top-level only
`useState`/`useReducer` must be at the top level of component functions. The linter enforces `react-hooks/rules-of-hooks`.

### Invoice status derivation — keep JS and SQL in sync
`deriveInvoiceStatus` logic lives in two places: `src/lib/invoice-status.ts` (JS) and the SQL CTEs in `src/lib/studio-kpis.ts` (`CASE` expressions). If you change the status rules (e.g. add a new status, change priority order), update **both** — the Studio/Portfolio KPIs will silently disagree with the rest of the app otherwise.

### Invoice editor — description column uses `minmax`, not `1fr`
The line-items grid is `grid-cols-[minmax(120px,1fr)_140px_110px_100px_32px]`. The description column must use `minmax(120px,1fr)` — plain `1fr` collapses to zero in constrained grid contexts.

### Invoice notes vs payment instructions — different storage
These two editor fields look identical but persist differently:
- **Notes** — stored per-invoice on `Invoice.notes`; the detail view and PDF render it from the invoice record. `UserPreference.data.invoiceNotesDefault` only pre-fills the editor for *new* invoices and is saved back onBlur. Deep-link: `/settings#invoice-notes-default`.
- **Payment instructions** — preference-only (`UserPreference.data.invoicePaymentNote`), never stored on the `Invoice` record; the detail view and PDF render the current preference value when non-empty. Deep-link: `/settings#payment-instructions`.

`invoiceDefaults` no longer contains `notes` — the "remember last invoice notes" behaviour has been removed.

### Editable invoice fields must survive three hops — or they silently don't persist
The invoice PATCH route (`src/app/api/projects/[id]/invoices/[invoiceId]/route.ts`) hand-maintains an explicit allow-list. A new editable field must be added in three places: the client PATCH body in `use-invoice-form.ts` (`handleSave`), the zod `PatchInvoiceSchema`, and the `data` object of `tx.invoice.update`. Miss any one and the edit is silently dropped (this happened twice: `issueDate`, then `currency`). Quotes/estimates avoid this class by spreading `...rest` from the parsed schema into the update — prefer that pattern for new routes. Corollaries: send cleared nullable fields as `|| null`, never `|| undefined` (`undefined` keys are dropped by `JSON.stringify`, so clears never reach the server — this broke clearing invoice notes and un-assigning a job); and call `router.refresh()` after a successful mutation before navigating, or the destination page can render stale data and the save looks lost.

### WorkOrder — polymorphic context, exactly one FK
`WorkOrder` links to either a `Job` (CLIENT project) or a `MaintenanceRequest` (PROPERTY project) — never both, never neither. The `WorkOrderPanel` component receives a `context` prop: `{ type: 'job', jobId }` or `{ type: 'maintenance', maintenanceRequestId }`. Pass the correct one; the API accepts whichever is set.

Work orders created via `NewWorkOrderModal` (the global shortcut) may have both `jobId` and `maintenanceRequestId` as null if the user skips the context step — this is valid for project-level work orders.

### WorkOrder — vendor can be null; must be assigned before billing
`WorkOrder.vendorId` is nullable. A work order without a vendor will not appear on the vendor's detail page and blocks bill creation. The expanded panel in `WorkOrderPanel` always shows an inline vendor picker (with `+ New vendor…` inline creation) to assign one after the fact.

### Bill — vendorId is required and auto-inherited
`Bill.vendorId` is a required field. The bill creation UI (both `WorkOrderPanel` and `IntakeBillModal`) has **no vendor picker** — the work order's vendor is silently passed as `vendorId`. If the work order has no vendor, "Add bill" is blocked. Always pass `vendorId` equal to the work order's vendor when creating a bill via the API.

### Inline entity creation — `__new__` sentinel, local state only
All entity picker `<select>` elements in the modals (`NewWorkOrderModal`, `IntakeBillModal`) and `WorkOrderPanel` use a `__new__` sentinel value to trigger an inline mini-form. Pattern: `onChange` checks `value === '__new__'` → shows creation form; on success, appends to local state list and auto-selects. The server is never re-queried — newly created entities are only in local state until the next page load.

Maintenance request creation is intentionally absent from the modals — the API requires `unitId`, unavailable in modal context.

### Never nest `<form>` — JobSelect inline adder uses div + type="button"
`JobSelect` (`src/components/projects/job-select.tsx`) renders inside parent `<form>`s in multiple places (`new-quote-form`, `client-quick-actions`, `time-tracker`, `invoice-form-fields`). Its inline "Add job" row must stay a `<div>` with a `type="button"` submit and Enter handled via `onKeyDown` (`e.preventDefault()` + add) — it was previously a `<form>`, and the nested submit bubbled to the outer form's `onSubmit`, creating a quote against the wrong job and navigating away before the new job appeared. Apply the same rule to any inline-creation UI: no `<form>` inside a component that may sit within another form.

### Job detail — margin is server-computed
The Costs and Margin summary cards on the job detail page (`/projects/[slug]/jobs/[jobId]`) are calculated at server render time. `WorkOrderPanel` mutates its own local state after creating work orders/bills, but the summary cards don't update until the page is hard-reloaded. If you add live margin tracking, move the calculation into a client-side derived value from the panel's state.

### Transaction table — dropdowns must use PortalDropdown
The table wrapper has `overflow-auto`, which clips absolutely-positioned dropdowns. Any dropdown/popover inside a scroll container must use `src/components/ui/portal-dropdown.tsx` (renders via `createPortal` into `document.body`, positions with `position: fixed` from `getBoundingClientRect`, auto-stamps `data-portal-dropdown`). Pair with `src/hooks/use-outside-click.ts` and `ignoreSelector: '[data-portal-dropdown]'`. Do not hand-roll `useAnchorRect` or `mousedown` capture listeners.

### Pivot — aggregation dropdown is in PivotFieldBar, not PivotToolbar
The "Sum of Amount / Count / Average…" select lives in `src/components/pivot/pivot-field-bar.tsx` (between Report Filters and Sort). `PivotToolbar` owns view mode, subtotals, grand totals, no-decimals, presets, and export only. Don't add aggregation back to the toolbar.

### Pivot table — sticky column widths are measured, not fixed
`PivotTable` uses `useLayoutEffect` to read actual `offsetWidth` from header `<th>` elements and stores them as `stickyOffsets[]` for the `left` CSS property. Do not add `minWidth` to sticky cells — it would break the auto-fit measurement.

### CSV column mapper — AI confidence goes inside `<option>` text
The pattern throughout the upload mapper is to embed confidence and sample data directly in the option label (e.g. `Description — 95% · e.g. Coffee Shop`). There is no `ConfidenceBadge` component and no external "AI suggests" links. Follow this pattern for any new selects that receive LLM validation.

### Upload flow — two steps, Dialog on completion
The progress bar has two steps: `upload` and `map & import`. When the import completes (`step === 'done'`), a shadcn `Dialog` modal offers "Import another file" (reset and stay on `/upload`) and "Go to transactions". Both actions POST `{ onboardingStep: 'done' }` to `/api/preferences` when onboarding; the former removes the onboarding query parameter.

### Make-rule snap — merges payee and category across commits
`pendingRuleSnapRef.current` in `transaction-table.tsx` merges each new `commitEdit` (category or payee) with the previous snap for the same row, using `resolvedValue ?? prevSnap?.value`. This ensures both fields are captured regardless of which order the user edits them.

### Rules live preview — both preview functions use AbortController
`runPreview` and `loadAll` both use an `AbortController` with a 10-second timeout. The abort clears `loading`/`loadingAll` state via the `finally` block, preventing the UI from getting stuck if the request hangs.

### AI write actions — always use the HITL confirm pattern
Every AI/agent write path (`applyEditorAction` or any future editor dispatch) **must** highlight changes and require user confirmation before they take effect — never apply silently. Use `usePendingAiChanges<T>()` from `src/hooks/use-pending-ai-changes.ts`:
1. Keep a `stateRef` synced via `useEffect` so the snapshot can be captured without adding state to `useCallback` deps.
2. Call `markPending(fieldName, stateRef.current)` before each state change in `applyEditorAction`.
3. Apply the `ai-changed` CSS class (defined in `globals.css` — throb animation) to the affected UI regions when `pendingFields.has(fieldName)`.
4. Render a Confirm / Undo banner when `hasPendingChanges` is true (copy the JSX from the existing invoice or quote editor).

Canonical implementations: `use-invoice-form.ts` (inline) and `quote-generator.tsx` (uses the hook).

Upload column mapping: `use-mapping-validation.ts` auto-applies ≥99% suggestions but marks them pending (highlight plus Undo/Keep banner, `ai-mapping-banner.tsx`); decision logic lives in `src/lib/ai-mapping-changes.ts`.

### API route pattern — `authedRoute` wrapper

New routes should use `authedRoute` from `src/lib/api-handler.ts` instead of inline auth/validation boilerplate. It handles:
- Clerk auth extraction
- Next.js async params awaiting
- Zod body parsing + validation
- Try/catch → error responses
- `NotFoundError` → 404

```ts
import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { requireProject } from '@/lib/authz'

const ParamsSchema = z.object({ id: z.string() })
const BodySchema = z.object({ name: z.string().min(1) })

export const POST = authedRoute<{ id: string }, z.infer<typeof BodySchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: BodySchema,
  handler: async ({ userId, params, body }) => {
    await requireProject(userId, params.id)
    // ... business logic
  },
})
```

Ownership lookups live in `src/lib/authz.ts` — always scope by `userId`. Routes with complex includes (e.g. invoices) should cast the result with `Prisma.ProjectGetPayload<{ include: ... }>`. Migration checklist: `docs/api-migration.md`.

### Component size cap — target ≤ 400 lines + shared PortalDropdown
Target ≤ 400 lines for new and refactored component files (several legacy components still exceed this and should be split when touched). Extract non-visual logic into `use*` hooks (sibling `hooks/` folder) and leaf JSX into their own files. Any dropdown/popover rendered inside a scroll container (`overflow-auto`) must use `src/components/ui/portal-dropdown.tsx` (renders via `createPortal` into `document.body`, positions with `position: fixed`, and stamps `data-portal-dropdown`) plus `src/hooks/use-outside-click.ts` with `ignoreSelector: '[data-portal-dropdown]'`. Do not hand-roll `useAnchorRect` or `mousedown` capture listeners.

### Content width — use the shells' `contentWidth` prop, not ad-hoc wrappers
`ProjectPageShell` and `PageShell` accept `contentWidth?: 'md' | 'lg'` (`md` = `max-w-3xl`, `lg` = `max-w-4xl`, left-aligned; logic in `src/components/layout/content-width.ts`). Constrain form/detail-style pages with it; leave data-dense pages (full-width tables, side-by-side layouts like the quote generator) fluid. Never add inner `max-w-*` wrapper divs on shell-based pages — migrate them to the prop.

### Clerk redirect fallbacks must point to existing routes

The app has no `/onboarding` or `/home` routes. New-user onboarding starts at `/categories` (business-type picker), driven by the typed `UserPreference.businessType` column. `/dashboard` redirects to `/categories` when `businessType` is unset.

In Clerk Dashboard → Configure → User redirects:
- **After sign-up fallback** must be `https://backoffice.cv/dashboard` (not `/onboarding`).
- **After sign-in fallback** should be `https://backoffice.cv/dashboard`.
- **After logo click** should be `https://backoffice.cv/dashboard` (not `/home`).

### Onboarding flow

New users: sign-up → Clerk redirects to `/dashboard` → `/dashboard` redirects to `/categories` (no `businessType`) → user picks type → `POST /api/setup/business-type` seeds categories, provisions missing Business overhead and Personal destinations for `freelance`/`property`, sets `UserPreference.data.onboardingStep` to `'accounts'`, and returns `redirectTo`. Existing owners and same-choice retries do not reseed categories or move historical assignments.

- **Freelance** → `/setup/work-profile` → Client Hub → `/projects/new?type=CLIENT`
- **Property** → `/portfolio?onboarding=1` → banner prompts "Add property" → `/projects/new?type=PROPERTY`
- **Personal** → `/bank-accounts?onboarding=1` → `/accounts/new?onboarding=1` → `/upload?onboarding=1`

`UserPreference.data.onboardingStep` tracks progress for the personal/bank flow. The Studio and Portfolio onboarding banners only remove the `?onboarding=1` query param on skip. The Bank Accounts and Upload banners post `onboardingStep: 'done'` when skipped; the `/accounts/new` form posts `onboardingStep: 'upload'` after account creation; `/upload` posts `onboardingStep: 'done'` after import completion.

### Bank import worker
- Before continuing bank-import work, consult local-only `docs/bank-import/SESSION_HANDOFF.md` and `docs/bank-import/SDD-dynamic-bank-connections.md` when available. These private documents are intentionally untracked; ask for sanitized context if missing. Treat them as attended-import context, not current rollout instructions. The unimplemented dynamic browser design is separate from the [native provider contract](docs/proposals/sdd-bank-connections-actual-port.md).
- `src/worker/**` and `src/lib/bank-import/**` execute in plain Node via `tsx`; never import Next.js, Clerk, React or client components there.
- Human sign-in/2FA is required every session. A user/bank semantic export playbook is persisted only after a verified CSV capture and a complete agent-led or safely observed takeover route; it contains only fixed intents/postconditions/navigation cues, never credentials or page text. Unsupported manual actions still permit capture/review but must not train a partial flow.
- Closing the Browser Use CDP connection does not stop the cloud browser. Always call `stopBrowser`; never log or return live-view/download URLs except the owner-scoped live-view API.
- Bank-import traces use `BankImportEvent.type = 'trace'`, are sanitized, owner-downloadable as JSON and retained for 30 days. Never log bank-page text/labels, credentials, OTPs, transaction data, filenames or full URLs.
- Bank-import dates are calendar strings (`YYYY-MM-DD`). `Transaction.date` is `timestamp without time zone` at midnight UTC; do not use `AT TIME ZONE` in bank-import date queries.
- The worker app is deployed separately with `fly deploy -c fly.worker.toml`; do not deploy it without explicit approval.
