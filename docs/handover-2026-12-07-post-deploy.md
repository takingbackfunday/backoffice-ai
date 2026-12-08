# HANDOVER — next session (post-v330 deploy): state, owner gates, gotchas

**Date:** 2026-12-07 (written at the end of session #8) · **Repo:** `~/backoffice-ai` (takingbackfunday/backoffice-ai) · **Audience:** the next agent session
**One-liner:** the Phase 2 deploy is done (v330 live, splits feature dark). What remains is owner-gated: pushing the session docs, enabling `LEDGER_SPLITS_ENABLED`, and the H5 review; Checkpoint C is next in the build sequence.
**Superseded (2026-12-08, session #9):** owner-gated items 1–2 executed — v331 pushed (CI + deploy green) and `LEDGER_SPLITS_ENABLED=1` (global; owner-accepted). H5 review pending. Next-session entry point: [`handover-2026-12-08-splits-enabled.md`](./handover-2026-12-08-splits-enabled.md).

## State at handoff (verified end of session #8)

- **Live v330** (`da77be2`) — Checkpoint B code deployed; health `ok`; post-deploy totals unchanged (`-5,430,162¢`; gate 5 holds). Flag `LEDGER_SPLITS_ENABLED` is **unset** (splits dark; split writes/UI inert; totals never depend on it).
- **`main` is ahead of `origin/main`** with the session #8 docs (close-out `42835e6` + this handover) — **unpushed by design**. Pushing deploys as docs **v331** and requires explicit owner approval.
- **Production DB:** Phase 2 additive schema applied and verified (`TransactionSplit`, `"LedgerLine"` view, `splitRevision` / `sourceSplitRevision` / `splitId`; guard triggers incl. on `TransactionSplit`; verification `t / t / 1 / 1 / 0 / 0`; 16,299 lines). The three idempotent `docs/sql` scripts were reapplied in order after the DDL.
- **NaN hardening live:** `docs/sql/ledger-line-view.sql` maps a numeric NaN amount → NULL `amountCents` (the row stays visible; readers never error). The one historical NaN row (2022-06-29, GMAS owner) was repaired to **-300.00** (owner-chosen provisional value) via `update_transaction`. Null-cents rows: 0.
- **MCP clients:** `list_transactions` output widened (`splits[]`). If a call fails with "Structured content does not match the tool's output schema … additional properties", that is a stale client catalog — reconnect (first attempt can time out; retry). Live catalog keeps its size with the flag off.

## Owner-gated next moves (ask before acting)

1. **Push the docs** (`42835e6` + this file) → deploys as a docs-only v331 via Actions.
2. **Enable splits (deploy-runbook step 6):** `flyctl secrets set LEDGER_SPLITS_ENABLED=1` — only on explicit owner request; then reconnect MCP → catalog gains exactly `get_transaction_splits` + `set_transaction_splits`; confirm totals unchanged; **H5 review on real data** follows.
3. **Checkpoint C** (debt payment splits) when the owner wants to continue building (owner answer H1g: batches resolve browser + MCP; sequence A → B → E → D1 → C → D2 → F).
4. **Any new production schema step** (e.g., Checkpoint C DDL): Neon MCP `prepare` → temp-branch rehearsal → `complete(apply_changes=true)`, additive only, owner confirmation per step; reapply the idempotent scripts afterwards.

## Loose ends / observations

- The repaired row's **-300.00 is provisional**; if the owner finds the true 2022 figure, correct it via `update_transaction` (row id `d705184e411354dc0f3a658a`). The source `2022_migration` import itself had 3 skipped rows (possible provenance).
- Tax-warning evaluation stays transaction-level (registered `exempt` in the gate-3 inventory) — revisit in a later checkpoint if needed.
- H1a–c (2026 imports, vendor/W-9 list, debt statements) await owner records; H1d email-in planned; H1f escrow pending.
- H5 = owner review of splits on real data — begins after flag enablement.

## Standing rules & gotchas

- Node 20: `source ~/.nvm/nvm.sh && nvm use 20` before every command.
- **Never** `git push` / `fly deploy` / set Fly flags without explicit owner approval; pushing `main` deploys via GitHub Actions; verify with `gh run list` (not `fly logs`).
- **Never `prisma db push` to production.** Production DDL goes through the Neon MCP; after any schema step reapply, in order: `period-lock-guard.sql` → `ledger-line-view.sql` → `split-sum-guard.sql` (idempotent; the expand scripts are NOT — never rerun them).
- `prepare_database_migration` splits on every semicolon: `phase-two-prod-expand.sql` is prepare-safe; **`ledger-line-view.sql` is not** (its header comment contains a semicolon — rehearse a comment-stripped body, or apply with `run_sql_transaction`); the two `$$` guard scripts are not (use `run_sql_transaction`).
- Disposable-PG suites (schema push first; explicit loopback URLs ending `_test`; no Docker on this machine): `pnpm test:splits-postgres` (**10** tests incl. the NaN guard), `test:ledger-postgres` (31), `test:allocation-batches-postgres` (14), `test:property-postgres` (17), `test:obligations-postgres` (5), `test:financial-statements-postgres` (16). Local `initdb`/`createdb` dance in the master handover.
- `pnpm validate:sql` requires the `"LedgerLine"` view applied (CI applies it; local runs need it too).
- Full local suite flake: use `CI=true pnpm vitest run --no-file-parallelism` (chrome-driven `src/worker/takeover-observer.test.ts` flakes under load).
- MCP catalogs cache per connection — reconnect after tool/flag/output-schema changes.
- Do not reproduce secrets in output; do not fetch XLSX/export files (authenticated download only).
- Session-start check: `cd ~/backoffice-ai && git status --short --branch && git log --oneline -3 && curl -sS https://backoffice.cv/api/health`.

## References

- `docs/handover-2026-12-06.md` — master handover; session #8 block (execution summary).
- `docs/handover-2026-12-07-deploy-execution.md` — runbook + execution record (steps 0–6, verification values).
- `docs/checkpoint-b-phase-two-report.md` — Checkpoint B scope, pinned semantics, evidence + deployment addendum.
- `docs/roadmap-accounting-depth-phase-two.md` — checkpoints A–F, human gates H1–H5, sequence.
