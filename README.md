# Backoffice AI

Single-owner bookkeeping, invoicing, and small-portfolio property management app built with Next.js, Prisma/Neon, Clerk, and an optional remote MCP interface.

> **Project status:** Actively developed for single-owner use (no multi-user RBAC or external tenant onboarding). Several newer modules — including attended bank import, inbound email receipts, and tax-close final approval — are feature-flagged and off by default or still being validated on real data. See [`docs/README.md`](docs/README.md) for what is live vs. gated vs. proposed.

## Features

### Transactions & Categorisation
- Import bank transactions via CSV, Excel (`.xlsx`/`.xls`, client-side sheet picker), or PDF bank statement extraction (OpenRouter `file-parser` + LLM)
- CSV structure detection (`src/lib/csv-structure.ts`): detects header rows past statement preambles, sniffs delimiters, repairs single-candidate rows shifted by unquoted commas, and surfaces preamble credit/debit totals when present
- Duplicate detection via SHA-256 hash over `(account, date, amount, description)`
- Priority-ordered rules engine (regex, amount ranges, payee/description match) with live preview and conflict detection
- Background AI rules agent suggests new rules from uncategorised patterns and manual edits
- Everyday transaction splits (feature-flagged via `LEDGER_SPLITS_ENABLED`): split a transaction into multiple signed lines across categories/projects while keeping the raw transaction amount immutable
- Pivot table view for cross-category and cross-project analysis
- Plain-language transaction search, inline row editing, make-rule quick popup, and bulk delete

### Projects — Freelance / Client (`CLIENT`)
- Client workspaces with jobs, time tracking, work orders, vendor bills, and payment tracking
- **Single-document Quote → Invoice pipeline**: build quotes from sections/line items with per-tag margin rules, templates, and service library items; version/amend quotes; convert accepted quotes to invoices with fulfillment tracking
- **Invoice lifecycle**: `DRAFT → SENT → PARTIAL → PAID` (or `VOID`), PDF download (`@react-pdf/renderer`), partial payments with optional bank-transaction linking, auto-match suggestions at import time, and void-and-replace renegotiation
- **Client Hub (`/studio`)**: KPI bar (accepted quotes, outstanding/overdue/collected invoices), clickable alert banners, quick actions, and expandable per-client cards

### Projects — Property Management (`PROPERTY`)
- **Portfolio dashboard (`/portfolio`)**: occupancy/revenue/alert KPIs, quick actions, and per-property accordion cards with unit-level lease, ledger, maintenance, and message tabs
- Units, leases, lease PDF generation & public signing links, rent generation, maintenance kanban board, work orders, and tenant portal (`/portal`)
- Public rental listing pages and multi-step rental application form with single-use document upload tokens

### Receipts
- Mobile-friendly receipt image capture and upload with client-side WebP thumbnail compression (stored in UploadThing)
- Single-call vision extraction via OpenRouter (`anthropic/claude-sonnet-4.6`) returning structured vendor/date/total/line-item JSON, plus transaction-link suggestions
- Email-in receipts and draft bills are implemented behind `INBOUND_RECEIPTS_ENABLED` (off by default; requires Resend inbound webhook/MX setup)

### Tax, Reporting & Remote MCP (`/mcp`)
- Dashboard currency conversion (`USD` / `EUR` / `GBP`) using ECB monthly rates (Frankfurter.app) with carry-forward fallback
- **Tax Hub (`/tax`)**, **Rental Tax Close (`/tax-close`)**, **1099-NEC Readiness (`/tax-1099`)**, and **Interim Financial Statements (`/financial-statements`)**: cash-basis workpapers, statement-period tracking, disjoint cash bridges, content-hashed snapshots, period locks, and PDF/XLSX/CSV exports (most write/approval capabilities are gated behind feature flags; final tax-close approval is off by default; Schedule C freelance close and Phase 3 property accounting features are unbuilt)
- **Remote Streamable HTTP MCP server (`/mcp`)**: Clerk OAuth (`finance:read` / `finance:write`) exposing typed read and prepare-and-approve bookkeeping tools for OpenCode and Claude Code. See [`docs/finance-mcp.md`](docs/finance-mcp.md) and [`docs/mcp-product-parity.md`](docs/mcp-product-parity.md) for the exact tool catalog and current gaps.

### In-App AI Agent
- **Omni AI Agent (`POST /api/agent/omni`)**: single page-context-aware agent with a flat tool set covering finance, property, and studio data, plus human-in-the-loop (Confirm / Undo) editor actions on invoice and quote pages
- Separate background **Rules Agent** (`GET /api/agent/rules`) for generating categorisation rule suggestions

### Attended Bank Import (Experimental / Gated)
- Optional **Fetch from bank** flow behind `BANK_IMPORT_ENABLED=1` (and optional `BANK_IMPORT_ENABLED_USER_IDS` allow-list), running on a separate Fly.io worker (`fly.worker.toml`) via Browser Use Cloud
- Currently targets **Chase** and **N26** only; the user signs in and completes 2FA in an embedded live browser (no bank passwords stored)
- Includes a manual take-over fallback because autonomous navigation and date-picker handling across real bank UIs are still being calibrated (manual CSV/Excel/PDF upload remains the primary intake path)

## Stack

- **Framework**: Next.js App Router (`output: standalone`), TypeScript
- **Hosting**: Fly.io (`shared-cpu-1x`, 1GB RAM, `fra` region, suspend-when-idle) + separate on-demand worker for bank import
- **Auth**: Clerk (app sessions + MCP OAuth)
- **Database**: PostgreSQL (Neon) via Prisma 7 + `@prisma/adapter-neon` + `@neondatabase/serverless` (WebSocket transport for `$transaction` support)
- **Styling**: Tailwind CSS 4 + shadcn/ui
- **AI**: OpenRouter (`deepseek/deepseek-v4.1-flash-1017` for general agent/rules/mapping; `anthropic/claude-sonnet-4.6` vision for receipts; `file-parser` + LLM for PDF statements)
- **PDF & Spreadsheets**: `@react-pdf/renderer`, SheetJS (`xlsx`), PapaParse

## Development

```bash
pnpm install
pnpm dev
```

Requires a `.env.local` with Clerk, Neon (`DATABASE_URL` and non-pooled `DIRECT_URL`), OpenRouter, UploadThing, and `ENCRYPTION_SECRET`. See [`CLAUDE.md`](CLAUDE.md) for the full variable list and development conventions.

### Checks

```bash
pnpm lint
pnpm test
pnpm run build:capabilities --check
DIRECT_URL="postgresql://x:x@localhost/x" pnpm build
```

Real-database integration suites (`pnpm test:ledger-postgres`, `pnpm test:splits-postgres`, `pnpm test:tax1099-postgres`, `pnpm test:final-approval-postgres`, etc.) run against disposable loopback `*_test` PostgreSQL databases in CI (`.github/workflows/ci.yml`).

Run the synthetic live-model evaluation with `pnpm eval:deepseek` (uses `OPENROUTER_API_KEY` from `.env.local` against synthetic fixtures only).

## Deployment

Hosted on Fly.io. Pushing to `main` triggers CI and deployment via GitHub Actions (`.github/workflows/deploy.yml`, requiring the `FLY_API_TOKEN` repository secret).

```bash
fly deploy                       # Manual web deploy
fly deploy -c fly.worker.toml    # Manual bank-import worker deploy (separate app)
fly ssh console                  # SSH into the running web container
```

**Schema changes:** Apply additive SQL migrations to production Neon *before* deploying code that depends on new columns/tables (otherwise Prisma full-row reads fail with `P2022`). Use the non-pooled `DIRECT_URL` (no `-pooler` in hostname) for Prisma CLI commands; avoid running `prisma db push --accept-data-loss` blindly against production.

## Pending / Optional Setup

### Transactional email (Resend) — not configured in production
Invoice/quote emailing and tenant message notifications are implemented in `src/lib/email.ts`, but until `RESEND_API_KEY` is set in Fly secrets, email sending is **silently skipped** (UI "send" flows still record status transitions locally).

1. Verify `backoffice.cv` in [Resend](https://resend.com)
2. Set Fly secrets:
   ```bash
   fly secrets set RESEND_API_KEY=re_... RESEND_FROM="Backoffice <noreply@backoffice.cv>"
   ```

## Documentation

- [`CLAUDE.md`](CLAUDE.md) — developer/agent workflow, env vars, and codebase gotchas
- [`codebase_map.md`](codebase_map.md) — page routes, API entry points, and module index
- [`docs/README.md`](docs/README.md) — guide to active contracts, runbooks, feature specs, unbuilt proposals, and archived dev logs
