# H5 review — splits on real data (MCP path): record

**Date:** 2026-12-08 (session #10) · **Repo:** `~/backoffice-ai` · **Scope:** owner-scoped MCP verification of splits on one real transaction. Browser drawer Save/Remove were **not** exercised on real data (owner chose the MCP path and accepted the MCP tie-out in lieu of a UI eyeball — see Deviations).

## Outcome

**Pass (MCP/backend path).** Create → verify → edit (CAS) → stale-write rejection → unsplit all behaved as specified on real data, with totals unchanged at every stage. The splits track may be relied on via the MCP/API path. One UI finding logged (F1 below); browser-path reliance should wait for that fix or for an explicit owner acceptance of the MCP-only reversal route.

## Test transaction

- `cmnjxoshd00i1ykoegdn2bbnb` — 2025-12-10, **-7.11 USD**, `SOLI HOME CENTER TRUE`, Maintenance supplies / Sandy Hills
- Pre-state: `splitRevision 0`, `splits: []`
- Baseline totals (all stages): `summarize_transactions` 2000-01-01 → 2026-12-31 USD net **-23,232.08**, count **5,100**

## Steps executed (all owner-confirmed in conversation before each write)

1. **Create via MCP** — `set_transaction_splits` (`expectedSplitRevision 0`, idempotency key `h5-soli-split-20261208-1`): lines **-4.00 / -3.11**, both Maintenance supplies / Sandy Hills, notes "H5 test split". Result: revision **0 → 1**, Σ = -7.11 exactly.
2. **Read-back** — `get_transaction_splits` identical; `list_transactions` shows parent `categoryId/projectId = null` with `splits[]` carrying category/project per line. Totals unchanged.
3. **Edit round-trip** — `set_transaction_splits` (`expectedSplitRevision 1`): lines **-5.00 / -2.11**. Result: revision **1 → 2**.
4. **Stale-CAS probe** — re-send with `expectedSplitRevision 1` (lines -1.00 / -6.11): **rejected** ("Splits changed since revision 1; the current revision is 2. Reload and try again."); read-back confirmed nothing was written (still -5.00 / -2.11 at revision 2).
5. **Unsplit via MCP** — `set_transaction_splits` with a single **-7.11** line (Maintenance supplies / Sandy Hills, `expectedSplitRevision 2`): revision **2 → 3**, `splits: []`; parent categoryId/project restored in `list_transactions`. Totals unchanged.
   - Nuance (pinned Checkpoint-B semantics, not a regression): the legacy category *label* is `null` after unsplit while `categoryId` is correctly restored — readers resolve the name from the ID; the label is never restored.

## Deviations from the H5 checklist (`handover-2026-12-08-splits-enabled.md`)

- Step 1 done via MCP instead of the browser drawer (owner request). Same service underneath (drawer saves go through the one split service), so Σ/CAS/lock/ownership are the same code path; the drawer's Save button itself is unexercised on real data.
- Step 4 browser Remove-split probe skipped (owner choice); F1 below is code-confirmed, not runtime-confirmed.
- Owner UI eyeball (dashboard/statements/pivot in browser) not done — owner stated they trust the MCP tie-out (2026-12-08). MCP totals were verified byte-identical at every stage instead.

## Finding F1 — UI unsplit dead-end for multi-line splits (severity: medium, UX)

In `src/components/transactions/split-drawer.tsx`:

- `removeSplit` requires the surviving line to equal the parent amount (lines ~224–226, ~366) — impossible for a genuine 2+ line split of non-zero lines.
- `saveSplit` requires ≥ 2 lines (lines ~173–175), so the error's remedy ("Save a matching single line first") is unreachable in the UI.

The server/API and MCP support a 1-line unsplit (used successfully in step 5 above), so splits are reversible — just not through the browser drawer. **Recommended fix:** allow the drawer to save a single line as an unsplit (promoting its category/project), or otherwise route the UI flow to the 1-line path. Until fixed, browser-created splits should be treated as MCP-reversible only.

**Fix implemented locally 2026-12-08 (session #10, unpushed):** UI-only change in `split-drawer.tsx` / `split-line-row.tsx` — line-delete floor 2 → 1, Save accepts 1 line when a split exists (the existing Σ check still requires that line to equal the parent amount; a 1-line save on an unsplit row is refused), success notice distinguishes "Split removed", and the Remove-split guidance now points at the reachable flow. No server/schema change (the 1-line PUT path was already implemented and real-data verified via MCP above). Verified locally: ESLint clean, `splits.test.ts` + `ledger-lines.test.ts` green (28 tests), production build green. **Not yet deployed** — browser-path verification on real data still pending a deploy (owner-gated push) and a drawer unsplit exercised in the browser.

**Update later 2026-12-08 (session #10 continued):** fix pushed and deployed as **v332** (CI + Fly green, health `ok`). Browser-path verification (drawer save + single-line unsplit exercised in the UI) still owed — owner eyeball pending; MCP-path verification above stands.

## State after review

- Test transaction unsplit; `splitRevision` retained at 3; no test split lines remain.
- Totals: USD net **-23,232.08 / 5,100** (unchanged throughout).
- No code changes in this session; docs-only record. Nothing pushed.

## Still owner-gated

- Pick next checkpoint: **C** (debt payment splits) vs **E** (1099 readiness — protects the 2027-01-15 window).
- Push the accumulated docs (`4683d16` + this record) as v332, or bundle with the next code push — explicit approval required.
- Schedule the F1 UI fix (or accept MCP-only reversal) before relying on browser unsplit.
- Allow-list scoping decision for D/E flags at design time; H1a–c/f records still pending.

**Supersession (2026-12-10):** the F1 fix above shipped in v332 (deployed 2026-12-08) — the "unpushed / not yet deployed" notes earlier in this record are superseded. The MCP splits round-trip was re-verified on real data 2026-12-10 (create rev 4 → single-line unsplit rev 5, parent category/project restored, owner totals and TY2025 1099 preview unchanged; see `docs/mcp-pass-record-2026-12-10.md`). Browser drawer Save/Remove has still not been exercised in the browser; per-track H5 on Dad's real data rides the arrival runbook (`docs/arrival-runbook.md`).
