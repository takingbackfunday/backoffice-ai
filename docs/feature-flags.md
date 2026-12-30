# Feature-flag audit (Stage A)

Date: 2026-12-17 · Scope: every `process.env.*_ENABLED*` read in `src/` (25 vars at the original audit; rows added since are noted). Stage C rows updated 2026-12-17; 22 vars at audit time. `REVIEW_PILOT_ENABLED` and `STATEMENT_INTERVAL_COVERAGE_ENABLED` rows added 2026-12-27 (bank-to-books Slice D1) — both were read in `src/lib/domain/review-pilot.ts` but missing from this audit. `REVIEW_RULES_ENABLED` added 2026-12-29.
Audit command:

```bash
grep -rhoE "process\.env\.[A-Z0-9_]*_ENABLED[A-Z0-9_]*" src --include='*.ts' --include='*.tsx' | sort -u
```

Decisions:
- **Keep** — still useful rollout/experimental/MCP consent gate; keep as-is.
- **Graduate** — shipped core behaviour; recommended default-on and flag removal in a follow-up code/tests PR (no flag changes made in Stage A; production changes require owner authorization).
- **Delete** — dead code; none found in this audit.

| Flag | Where read | Decision | Rationale |
|---|---|---|---|
| `SOURCE_STATEMENT_CHECK_ENABLED` | `src/lib/source-statements/flags.ts` | Keep | Code default off; exact `1` enables signed CSV previews, atomic capture with [restricted runtime privileges](source-statement-roles.md), post-commit comparison, return visits and explicit replacement. Global web switch, independent of interval coverage and attended import. [28 Dec rollout record](bank-to-books/STATUS.md#recorded-rollout) is not a live check. Disabling hides checks and stops capture; guards, retained evidence, deletion blockers and approved erasure remain. |
| `BANK_IMPORT_ENABLED` | `src/lib/bank-import/flags.ts` | Keep | Experimental attended bank-import worker; also needs `BANK_IMPORT_ENABLED_USER_IDS`. |
| `BANK_IMPORT_ENABLED_USER_IDS` | `src/lib/bank-import/flags.ts` | Keep | Gradual allow-list for the experimental bank-import rollout. |
| `CLOSE_VELOCITY_ENABLED` | `src/lib/workspaces/close-velocity-config.ts` | Graduate | Shipped Phase 1/3 tax-close velocity features; no longer a dark gate. |
| `DEBT_ESCROW_ENABLED` | `src/lib/debts/escrow-config.ts` | Graduate | Shipped PITI escrow ledger/splits (Schedule E Phase 3). |
| `DEPOSIT_LIFECYCLE_ENABLED` | `src/lib/deposits/service.ts` | Graduate | Shipped Phase 1 deposit lifecycle; service is covered by Postgres suites. |
| `FINANCIAL_STATEMENTS_ENABLED` | `src/lib/financial-statements/config.ts`, `src/lib/mcp/finance-tools.ts` | Keep | Interim statements feature + allow-list gate for partial rollout. |
| `FINANCIAL_STATEMENTS_ENABLED_USER_IDS` | `src/lib/financial-statements/config.ts` | Keep | Companion allow-list for the same rollout gate. |
| `GLOBAL_IA_V2_ENABLED` | `src/lib/domain/review-pilot.ts`, `src/app/api/preferences/route.ts` (meta), `src/components/layout/sidebar.tsx`, `src/app/activity/page.tsx`, `src/app/api/activity/route.ts` | Keep | Enables the Activity link and read-only feed over `ReviewReceipt` + `MonitorFinding`. Default off: `/activity` + `/api/activity` 404. Both states use the same profile-aware sidebar. Review is gated separately. |
| `INBOUND_RECEIPTS_ENABLED` | `src/lib/inbound-receipts/config.ts` | Keep | Email-in receipts built but intentionally off in production (Checkpoint D2). |
| `LEDGER_SPLITS_ENABLED` | `src/lib/ledger/splits-config.ts`, `src/app/transactions/page.tsx` | Graduate | Shipped ledger splits (SDD §3.9) with Postgres parity coverage. |
| `MCP_DIRECT_APPROVAL_ENABLED` | `src/lib/mcp/finance-access.ts` | Keep | Delegation ceiling: direct MCP write approvals must stay opt-in. |
| `MCP_SAVED_RULES_ENABLED` | `src/lib/mcp/finance-tools.ts` | Pilot | Saved rule list and preview. Apply additionally requires direct approval; historical proposals require C2. Migrate receipts before enabling. |
| `MCP_FINANCE_CHANGE_SETS_ENABLED` | `src/lib/finance/ledger-change-sets/config.ts` | Keep | MCP change-set channel rollout gate (C2). |
| `MCP_FINANCE_EXPORT_READS_ENABLED` | `src/lib/mcp/finance-report.ts` | Keep | MCP finance export read gate. |
| `MCP_FINANCE_PROPERTY_CHANGE_ENABLED` | `src/lib/finance/property-changes/config.ts` | Keep | MCP property-reassignment channel gate. |
| `MCP_OBLIGATIONS_READS_ENABLED` | `src/lib/mcp/obligations-data.ts` | Keep | MCP obligations read expansion gate. |
| `MCP_STATEMENT_ATTESTATION_ENABLED` | `src/lib/mcp/tax-close-data.ts` | Keep | Phase C owner-attested statement periods gate (requires `MCP_TAX_CLOSE_ENABLED`). |
| `MCP_STUDIO_READS_ENABLED` | `src/lib/mcp/studio-data.ts` | Keep | MCP Studio reads expansion gate. |
| `MCP_TAX_CLOSE_ENABLED` | `src/lib/mcp/tax-close-data.ts` | Keep | MCP tax-close read gate. |
| `MCP_TAX_INTAKE_ENABLED` | `src/lib/mcp/tax-intake-data.ts` | Keep | Only flag explicitly enabled in `fly.toml`; MCP tax intake gate. |
| `PERIOD_LOCKS_ENABLED` | `src/lib/period-locks/guard.ts` | Graduate | Shipped period locks; DB triggers are already installed via `docs/sql/period-lock-guard.sql`. |
| `PROPERTY_ACCOUNTING_ENABLED` | `src/lib/tax-close/proration-service.ts` | Graduate | Shipped Schedule E Phase 3 property accounting/proration. |
| `REVIEW_PILOT_ENABLED` | `src/lib/domain/review-pilot.ts` | Keep | Default-on kill switch (`!== '0'`): Monthly Review is available to all owners unless explicitly set to `0` as an emergency off. Not an opt-in rollout gate. |
| `REVIEW_RULES_ENABLED` | `src/lib/domain/review-pilot.ts` | Keep | Default off (`=== '1'`), also requires `REVIEW_PILOT_ENABLED`; enables Monthly Review Release 3 "rules in Review": read-only existing-rule check before a category pick and opt-in save-for-future-imports rule offers after a category apply. Routes 404 while off and `reviewDetail.features.rules` is false. Added to this audit by the 29 Dec 2026 review. |
| `REVIEW_BROAD_BATCH_ENABLED` | `src/lib/domain/review-pilot.ts` | Keep | Stage C C5a owner-selectable multi-row assignment batching (gated pilot **+** broad-batch) + C5b cross-group category batches and existing-rule dry-run (pilot-only gate, no independent broad-batch rollback — rollback is code revert/redeploy); default off. C5c tax-close bridge is domain-only/read-only and ships no new gate. |
| `REVIEW_FREELANCER_ENABLED` | `src/lib/domain/review-pilot.ts` | Keep | Stage C C3 freelancer invoice follow-up drafts (read-only candidate credits + editable `DRAFT_NOT_SENT` draft, no email send); default off, requires `REVIEW_PILOT_ENABLED` (kill switch). |
| `REVIEW_SPENDING_FX_ENABLED` | `src/lib/domain/review-pilot.ts` | Keep | Stage C C4 personal spending & FX explanations (read-only per-currency summary; spending separated from transfers, card settlements and loan principal; explicit ECB/Frankfurter FX only). Domain `spending-summary.ts` + gated POST preview route + `SpendingFxPanel` in /review; default off, requires `REVIEW_PILOT_ENABLED` (kill switch). No MCP surface yet. |
| `STATEMENT_INTERVAL_COVERAGE_ENABLED` | `src/lib/domain/review-pilot.ts`, `src/lib/domain/observed-coverage.ts` | Keep | Default-off opt-in (`=== '1'`): 4-tier statement-interval coverage plus the canonical statement-evidence breakdown, overlapping-close detection and mismatch links (Slice D1). Off → observed-only rows carry `evidenceBasisUnavailable: true` and no tier/evidence fields (never zero counts), and no statement-header/period reads run. Owner verified `=1` on production 2026-12-27; no flag change in Slice D. |
| `TAX_1099_ENABLED` | `src/lib/tax-1099/config.ts` | Graduate | Shipped Phase 2 1099 readiness service with dedicated Postgres suite. |
| `TAX_CLOSE_FINAL_APPROVAL_ENABLED` | `src/app/api/finance/tax-close/[closeId]/approve/route.ts`, `.../report/route.ts` | Keep | Tax-close final approval pilot; explicitly off in prod per `docs/tax-close-final-approval.md`. |

## Notes for the owner

- No production flags were changed in Stage A. `fly.toml` still sets only `MCP_TAX_INTAKE_ENABLED = '1'`; Fly secrets/env remain the source of truth for the rest.
- Graduating a flag (default-on + deleting the branch) changes production behaviour; schedule with the owner alongside the relevant deploy.
- MCP gates are authorization/rollout controls, not dead flags; keep them until the Stage B/C MCP parity plan explicitly retires them.
