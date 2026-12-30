# Documentation Index

Use this index to locate contracts, runbooks, designs and historical records. A directory name alone does not establish implementation, deployment or approval.

## Bank-to-Books

**[Start here](bank-to-books/README.md)** · [Current state](bank-to-books/STATUS.md) · [Remaining work](bank-to-books/ROADMAP.md) · [Decisions](bank-to-books/DECISIONS.md) · [P0 operational verification plan](bank-to-books/P0-OPERATIONAL-VERIFICATION.md) (plan only)

The project guide maps feature IDs to the [product requirements](proposals/prd-bank-to-books.md) and six technical contracts at their stable `proposals/` paths. It distinguishes implemented account-month and CSV work from the paused native bank design. Use dated status for rollout evidence.

## Active contracts & operator runbooks (`docs/`)

| Document | Purpose | Current state |
|---|---|---|
| [`finance-mcp.md`](finance-mcp.md) | Live `/mcp` tool contract, schemas, flags, and guardrails | Active |
| [`mcp-product-parity.md`](mcp-product-parity.md) | Page-to-MCP tool inventory (checked by `src/lib/mcp/finance.test.ts`) and remaining gaps | Active (partial parity) |
| [`sse-contract.md`](sse-contract.md) | Streaming SSE event contract for in-app agent routes | Active |
| [`api-migration.md`](api-migration.md) | Migration tracker for moving API routes onto `authedRoute` | In progress (~23% migrated); central tenant guard + `authedRoute` hardening landed in Stage A |
| [`feature-flags.md`](feature-flags.md) | Audit of all `*_ENABLED` flags with Keep / Graduate / Delete decisions | Active (Stage A M6) |
| [`migrations.md`](migrations.md) | Tracked Prisma migration baseline, additive migrations, and `db:guards` ownership | Active (Stage A M6) |
| [Source-statement roles](source-statement-roles.md) | Grant policy, rehearsal, runtime cutover and recovery | Active runbook |
| [Source-statement evidence purge](source-statement-evidence-purge.md) | Owner-wide erasure, counts, backups and restore | Approved requests only |
| [`playwright-e2e.md`](playwright-e2e.md) | Playwright smoke suite and Clerk test-instance auth fixture plan (T29/T13/T14/T01/T30 + dashboard) | Active (requires owner-provisioned Clerk test instance) |
| [`c2-release-review.md`](c2-release-review.md) | Ledger change-set retention, erasure, and manual CLI operator workflow | Active (`MCP_FINANCE_CHANGE_SETS_ENABLED=1`) |
| [`phase-c-design.md`](phase-c-design.md) | Approved design for owner-attested statement periods and payee merge | Implemented (`MCP_STATEMENT_ATTESTATION_ENABLED=1`) |
| [`tax-close-final-approval.md`](tax-close-final-approval.md) | Rental tax-close final approval pilot rules & disposable-PG validation record | **Flag off in prod** (`TAX_CLOSE_FINAL_APPROVAL_ENABLED` unset); coverage waivers unbuilt |
| [`arrival-runbook.md`](arrival-runbook.md) | Staged intake runbook for incoming real 2026 records | Ready for owner use |
| [`c2-rehearsal-runbook.md`](c2-rehearsal-runbook.md), [`staging-mcp-preview.md`](staging-mcp-preview.md), [`mcp-test-account.md`](mcp-test-account.md) | Isolated rehearsal and test-account setup guides | Active operator guides |
| [`bank-import/PRD-agent-bank-import.md`](bank-import/PRD-agent-bank-import.md) & [`SDD-agent-bank-import.md`](bank-import/SDD-agent-bank-import.md) | Attended Chase/N26 cloud-browser file import | Separate gated fallback; verify actual access before use |
| [`sql/`](sql/) | Idempotent DB views/guards (used by CI and Postgres test suites) and prod expand DDL | Active |

## Feature specs & roadmaps (`docs/specs/`)

- **Bank Accounts:** [PRD](specs/prd-bank-account-management.md) · [SDD](specs/sdd-bank-account-management.md)
- **Monthly Review:** [PRD](specs/prd-monthly-review.md) · [MCP extension](specs/monthly-review-mcp-extension.md) · [Release record and procedure](specs/monthly-review-release.md)

Design PRDs, SDDs, and roadmaps for features that are shipped or partially shipped:

- **Accounting Depth & Close Velocity** (`prd-accounting-depth-and-close-velocity.md`, `sdd-accounting-depth-and-close-velocity.md`, `roadmap-accounting-depth-phase-two.md`):
  - Phase 1 (project roles, bulk attribution/allocation, deposit lifecycle, tax warnings, period locks, comparative P&L): **shipped**
  - Phase 2 (ledger splits, debt payment splits, direct bills, 1099 readiness): **shipped**; email-in receipts (D2) **built but off in prod** (`INBOUND_RECEIPTS_ENABLED` unset)
  - Phase 3 property accounting (fixed-asset depreciation schedule, mileage log, shared-overhead proration, PITI escrow): **shipped** under Schedule E Phase 3 below; statement of cash flows: **unbuilt / proposed**
- **Interim Financial Statements** (`prd-interim-financial-statements.md`, `sdd-interim-financial-statements.md`, `roadmap-interim-financial-statements.md`): **shipped** behind `FINANCIAL_STATEMENTS_ENABLED` (owner-declared balances; no real lender package issued yet)
- **Schedule E Phase 3 & MCP Hardening** (`prd-schedule-e-phase3-and-mcp-hardening.md`, `sdd-schedule-e-phase3-and-mcp-hardening.md`): **shipped** R0–R3 (2026-12-13, `cf2dcf0`) — MCP `lastImportAt` Date serialization fix + all-tool contract test, per-property Schedule E Lines 3–21 with Line 19 detail and shared-overhead proration (`2026.1` snapshots; `2025.1` byte-identical), fixed-asset register + MACRS depreciation, mileage log, and PITI escrow splits/reserve ledger including ES-R4 servicer-balance anchors
- **MCP-First Tax Experience** (`prd-mcp-first-tax-experience.md`, `sdd-mcp-first-tax-experience.md`): Phases A–C **implemented**; real TY2025 completion waived by owner decision
- **MCP subsystem SDDs** (`sdd-backoffice-mcp-expansion.md`, `sdd-mcp-ledger-change-sets.md`, `sdd-mcp-obligations-reads.md`, `sdd-mcp-studio-reads.md`, `sdd-mcp-transaction-property-reassignment.md`): **implemented** behind their respective feature flags (see `finance-mcp.md`)

- [Saved categorization rules through MCP](specs/sdd-mcp-saved-rules.md) — Implemented behind `MCP_SAVED_RULES_ENABLED`, with separate review for historical changes.
- [Project canonicalization SDD](specs/sdd-project-canonicalization.md) — **Closed and archived** (2026-12-22). `Project` / `projectId` are canonical. Releases v393 and v394 retain REST/MCP compatibility aliases.

## Other proposals and design records (`docs/proposals/`)

- **Composable Finance MCP** — [PRD](proposals/prd-composable-finance-mcp.md) · [SDD](proposals/sdd-composable-finance-mcp.md) · [Assessment](proposals/mcp-architecture-assessment.md). Optional guidance and independently verifiable evidence across one connector. Monthly Review is the first read-only pilot.
- [Canonical statement evidence status](proposals/sdd-canonical-evidence-status.md) — design background. For the implemented account-month evidence breakdown and review versioning, use [Increment 1 §5](proposals/sdd-bank-to-books.md).
- [Periodic financial review PRD](proposals/prd-mcp-first-hitl-assistant.md) — Choose Personal, Property or Freelance once. Review selected accounts, assign transactions to properties or clients, and mark personal entries on business statements.
  - [A · Hardening and business type](archive/sdd-stage-a-hardening.md) (shipped `v367`, archived) → [B · Review pilot](proposals/sdd-mcp-first-hitl-assistant.md)
  - [C · Extensions](proposals/sdd-stage-c-extensions.md) and [D · Later decisions](proposals/sdd-stage-d-later-decisions.md) (scrapped 2026-12-17)
- [`prd-rental-tax-close.md`](proposals/prd-rental-tax-close.md) & [`sdd-rental-tax-close.md`](proposals/sdd-rental-tax-close.md) — Multi-regime tax close proposal adding a **Schedule C (freelance)** regime alongside Schedule E. **Schedule C is not implemented** (0 references in `src/`); the rental (`SCHEDULE_E`) close core shipped separately and is documented under `docs/finance-mcp.md` and `docs/tax-close-final-approval.md`.

## Archived development logs (`docs/archive/`)

**Local-only exception:** `archive/bank-to-books/` contains historical evidence, not instructions. It is intentionally excluded from Git and Docker. Never force-add it. Normal onboarding requires no archive access.

- [Job totals and scheduled rent](archive/job-totals-and-scheduled-rent.md) — Calculation corrections retained from the retired Connected Work proposal.

Point-in-time session handovers (`handover-*.md`), checkpoint reports (`checkpoint-*-report.md`), and historical verification/audit records (`accounting-depth-phase-one-verification.md`, `gate-7-connection-preflight.md`, `h5-splits-review-2026-12-08.md`, `mcp-live-audit-2026-11-29.md`, `mcp-pass-record-2026-12-10.md`), plus Stage B local verification (`stage-b.md`), Stage A hardening SDD (`sdd-stage-a-hardening.md`, shipped `v367`), and the Stage C C6 WCAG audit (`wcag-c6-audit.md`). Kept for traceability; do not treat them as current product status.
