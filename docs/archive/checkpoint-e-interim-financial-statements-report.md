# Checkpoint E report — Hardening + enablement (Interim Financial Statements)

**Date:** 2026-12-03 · **Branch:** `feat/financial-statements` (6 commits) · **Flag:** `FINANCIAL_STATEMENTS_ENABLED` (default off)
**Status:** code + local gate sweep complete. **H2 (db:push), H4 (deploy + credential rotation) and H5 (issue) remain owner gates** and are not executed.

## Hardening pass

The reviewer and adversary subagents could not run in this environment (their default model is not provisioned), so an equivalent structured pass was run directly: owner-scoping audit of every query, an adversarial read of the math and serialization layers, executable probes on pure modules, and checks against every safety promise in SDD §13 and PRD §6.

Findings fixed:

1. **MCP `bucketTotals` leaked raw cents numbers** (`summarizeStatementsPreview` converted only `*Cents`-keyed fields; bucket keys are names, so `REVENUE: 250000` shipped as a number). Now every bucket value is a fixed-2 string; locked with a test.
2. **`list_balance_anchors` returned both raw `balanceCents` and a formatted `balance`** — now only the fixed-2 `balance`, matching `list_balance_items`.

Checks that found nothing material (verified by reading and existing tests):

- Owner scoping on every service/loader query; foreign IDs → 404 for sets, anchors, debts, balances, items, snapshots, exports.
- Non-waivable blockers cannot be waived (waivers are ignored for them; issue stays blocked).
- Issue is unreachable from MCP by construction: no issue tool exists and the freeze tool rejects `isDraft:false` (409).
- Balance invention is impossible at issue: missing anchors/debt balances are non-waivable blockers; the zero-fallback in `balanceAt` is surfaced as `noAnchor` provenance + blocker.
- Serialization determinism: `creationDate`/`modificationDate` pinned to the snapshot; XLSX and PDF byte-identical in tests; stored payloads never change.
- Freeze revision races surface as 409 (unique `(setId, revision)` + P2002/P2034 mapping).
- Evidence digit-run rejection and 500-char cap enforced at the service; routes also cap lengths.
- Decimal→cents conversions all go through `centsFromDecimal` (no float drift).
- Mixed-currency sets blocked; the engine helpers for comparatives cannot mix currencies.

## Full local gate sweep (all green)

| Command | Result |
|---|---|
| `pnpm lint` | 0 errors; 87 pre-existing warnings, none in new files |
| `pnpm test` | 104 files / 1,251 tests passed (gates 1–13, 15 in pure/service tests) |
| `pnpm test:tz` | 115 tests passed |
| `pnpm run build:capabilities --check` | 50 capabilities written, no missing sidecars |
| `DIRECT_URL=… pnpm build` | compiled successfully, all routes including `statements-export` |
| `pnpm validate:sql` | unchanged — no raw SQL was added |
| Postgres suites (`ledger`, `obligations`, `financial-statements`) | run in CI on disposable DBs; the new job is `pnpm test:financial-statements-postgres` |

## Remaining human gates

| Gate | What | Owner action |
|---|---|---|
| **H1** | PRD §9 answers (borrower entity, business accounts/`Personal`, lender format + as-of + prior-year BS, debts, property basis + 2025 Form 4562, Dec-2025 + Nov-2026 statements) | Answer the six questions |
| **H2** | `db:push` of the additive DDL (new enums/models + `Category.statementRole`) | Explicit confirmation; non-pooled `DIRECT_URL` |
| **H3** | Data track: import Jan–Nov 2026; collect statement balances, debt statements, Form 4562, lease deposits; fix known misclassifications | Owner supplies; agent helps via MCP |
| **H4** | Deploy: push to `main` → Fly; **rotate the Neon credential first** | Explicit approval |
| **H5** | Review → waivers → attestation → Issue (app-only) | Owner |

No push, deploy or `db:push` has been performed. After H2/H4, enable for the owner with `FINANCIAL_STATEMENTS_ENABLED=1` and `FINANCIAL_STATEMENTS_ENABLED_USER_IDS=<owner Clerk id>`, then run the five-step flow against real data.

## Deferred (unchanged from the SDD's phase notes)

- Prior-period P&L comparative columns (R8); the engine and the XLSX/PDF comparative column for the balance sheet already exist.
- MCP writes for anchors, debts and balance items (phase 2, owner-stated provenance).
