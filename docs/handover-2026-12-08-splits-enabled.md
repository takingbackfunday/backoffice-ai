# HANDOVER — next session (post-splits enable): state, H5 checklist, owner gates & gotchas

**Date:** 2026-12-08 (end of session #9) · **Repo:** `~/backoffice-ai` (takingbackfunday/backoffice-ai) · **Audience:** the next agent session
**One-liner:** `LEDGER_SPLITS_ENABLED=1` is live — **global scope, owner-accepted** (production is multi-tenant; this flag has no allow-list). Totals verified unchanged; the splits track now awaits its **H5 review on real data** (0 splits written so far). Next build is Checkpoint C or E — owner's call (E protects the 2027-01-15 1099 window).
**Update (2026-12-08, session #10):** H5 executed via MCP on one real transaction — pass on the MCP/backend path (create/edit/CAS-reject/unsplit; totals unchanged); browser drawer paths unexercised (owner accepted MCP tie-out in lieu of UI eyeball); UI-unsplit dead-end logged as finding F1. Record: [`h5-splits-review-2026-12-08.md`](./h5-splits-review-2026-12-08.md). Test transaction left unsplit at revision 3.

## State at handoff (verified 2026-12-08)

- **Live v331** (`471d97e`, docs-only; runtime identical to v330 `da77be2`): CI + Fly deploy green (2026-12-07); health `ok` (2026-12-08).
- **`LEDGER_SPLITS_ENABLED=1` set and live** (2026-12-07 ~17:03Z; rolling restart healthy; `printenv` = 1). The split editor, write APIs and the two MCP tools are ON.
- **Scope — important: global, no allow-list.** Production serves **7 Clerk users**; the splits flag is a bare process-env boolean (as specified in SDD §3.9), unlike `BANK_IMPORT_ENABLED_USER_IDS` / `FINANCIAL_STATEMENTS_ENABLED_USER_IDS`. Enabling went app-wide for all tenants. **Owner decision on record (2026-12-07): keep it global** (early access acceptable). Decide the allow-list question explicitly for the D/E flags when those are built.
- **MCP catalog:** gained exactly `get_transaction_splits` (read) + `set_transaction_splits` (owner-stated write; `expectedSplitRevision`, idempotency key validates only) — **25 tools**. Catalogs cache per connection: reconnect after flag/tool changes (first attempt can time out; retry). A refreshed session validates `list_transactions` normally again (v330's "additional properties" symptom is gone).
- **Parity write-up (gate-5-style):** owner-scoped totals byte-identical pre/post flag — `summarize_transactions` full range = USD net **-23,232.08**, count **5,100**; DB: `TransactionSplit` **0** rows, `splitRevision <> 0` **0** rows; view parity **16,422 = 16,422**; no rows created since flag enablement (all users).
- **H5: not started** — 0 splits written; checklist below.
- **Git:** `main == origin/main` through v331. This close-out commit (this file + tracker/master/report updates) is **local-only, unpushed by design** — pushing deploys as docs-only **v332** and needs explicit owner approval.
- **Row-count drift vs session #8 (16,299 → 16,422) explained:** +123 rows created 2026-12-07 16:45–16:50 by **another tenant's imports** (2 batches: `cmxdi4ziw…` 28 rows, `cmxdibb9n…` 95 rows; dates Nov 4 – Dec 6 2026) — not owner data, no impact on owner totals. Owner user = `user_3Bij…` (owns the repaired row `d705184e…`; owner data runs through 2025-12-30 — the **2026 import is still pending, H1a**).

## H5 review — splits on real data (ready to run; owner drives, agent verifies)

Pre-state for the parity checks: 0 splits; totals as above.

1. **Browser `/transactions`:** open the split drawer on a real transaction (first pass: something small/reversible). Rules: 2–50 non-zero lines, mixed signs allowed, **Σ lines == parent exactly**. On save, the parent's category/project clears; the lines carry the allocations.
2. **Agent verifies (read-only):** lines sum == parent; `splitRevision` bumped exactly +1; `summarize_transactions` unchanged (**-23,232.08 / 5,100**); owner eyeballs dashboard/statements/pivot unchanged.
3. **Edit round-trip:** re-save an edit — CAS (`expectedSplitRevision`) behavior; re-check parity.
4. **Unsplit (DELETE):** survivor = sole line or `keepLineId`; multi-line without one → `400 SPLIT_UNSPLIT_CHOICE_REQUIRED`; unsplit restores the parent exactly — or keep the split if it is real.
5. **MCP (owner client, after reconnect):** 25-tool catalog; `get_transaction_splits` read-back of the created split; optional single-row `set_transaction_splits` write with in-conversation confirmation.
6. **Record outcome:** pass → H5 sign-off; material findings → pause the track (roadmap H5).

Out of scope for this pass: debt payment splits (Checkpoint C), tax-close bulk allocation on split rows beyond a read-through, tax-warning line-level parity.

## Owner-gated next moves (ask before acting)

1. **Run the H5 review** (above) — the splits track is not "relied on" until it passes.
2. **Next checkpoint:** the post-deploy handover named Checkpoint C (debt payment splits), but the roadmap's recommended sequence is **A → B → E → D1 → C → D2 → F** — E protects the 1099 date gate (report usable by **2027-01-15**). Owner picks E or C first.
3. **Push the session docs** (`v332`, docs-only) — or bundle with the next code push; explicit owner approval required either way.
4. **Phase 2 flags for D/E (when built):** decide allow-list scoping (`*_ENABLED_USER_IDS`) at design time — the splits flag going global was a one-off accepted; make the choice explicit for `INBOUND_RECEIPTS_ENABLED` / `TAX_1099_ENABLED`.
5. **Any new prod schema step:** Neon MCP `prepare` → temp-branch rehearsal → `complete(apply_changes=true)`, additive only, owner-confirmed per step; reapply the idempotent `docs/sql` scripts afterwards.

## Loose ends

- Repaired row `d705184e…` (**-300.00 provisional**): correct via `update_transaction` if the true 2022 figure surfaces; the source `2022_migration` import had 3 skipped rows.
- Tax-warning evaluation remains transaction-level (registered `exempt` in the gate-3 inventory).
- H1a–c (2026 imports, vendor/W-9 list, debt statements) and H1f (escrow — non-blocking) await owner records; H1d (email-in setup) planned.

## Standing rules & gotchas

- Node 20 via nvm; **never** push/deploy/set flags without explicit owner approval; verify deploys with `gh run list` (not `fly logs`).
- **Never `prisma db push` to production.** Prod DDL via the Neon MCP; after any schema step reapply in order: `period-lock-guard.sql` → `ledger-line-view.sql` → `split-sum-guard.sql` (idempotent); never rerun the expand scripts.
- Prepare splitting: `phase-two-prod-expand.sql` is prepare-safe; `ledger-line-view.sql` is **not** (header comment semicolon → comment-stripped body or `run_sql_transaction`); the `$$` guard scripts → `run_sql_transaction`.
- PG suites: schema push first; explicit loopback `_test` URLs; `test:splits-postgres` = **10** tests; `validate:sql` needs the view; full-suite flake → `CI=true pnpm vitest run --no-file-parallelism`.
- MCP catalogs cache per connection — reconnect after flag/tool/output-schema changes (first attempt can time out; retry).
- **Multi-tenant production:** 7 users; agent surfaces are owner-scoped (`user_3Bij…`). Raw SQL can see other tenants — do not touch or surface their data.
- Do not reproduce secrets in output; do not fetch XLSX/export files (authenticated download only).
- Session start: `cd ~/backoffice-ai && git status --short --branch && git log --oneline -3 && curl -sS https://backoffice.cv/api/health`.

## References

- `docs/handover-2026-12-07-post-deploy.md` — previous entry point (session #8 state; its items 1–2 now executed).
- `docs/handover-2026-12-07-deploy-execution.md` — runbook + execution record (steps 0–6; step 6 executed).
- `docs/checkpoint-b-phase-two-report.md` — Checkpoint B scope, pinned semantics, evidence + addenda.
- `docs/roadmap-accounting-depth-phase-two.md` — checkpoints A–F, gates H1–H5, tracker rows updated.
