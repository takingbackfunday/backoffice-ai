# HANDOVER — next session: BUILD-READINESS focus (owner correction, 2026-12-09)

**Date:** 2026-12-09 · **Repo:** `~/backoffice-ai` · **Audience:** the next agent session
**One-liner:** Phase 2 code for A/B/C/E is shipped and live (`06425ae`); the goal **right now is development — a container ready for Dad's data/docs in about a week — not adding that data**. Real-data entry, H5 reliance and Checkpoint F formal closeout all come **after** the material arrives.

> This entry supersedes the "owner-gated next moves = DATA TRACK" sequencing in the previous (post-Gap1/Gap2) handover and the equivalent lines in the roadmap §6/tracker. Requirements, schemas and gates in the PRD/SDD are unchanged; only the immediate intent changed. The same correction is recorded at the top of `docs/prd-accounting-depth-and-close-velocity.md`, `docs/sdd-accounting-depth-and-close-velocity.md` (§1 intro + §6) and `docs/roadmap-accounting-depth-phase-two.md`.

## Inherited state (verified 2026-12-08/09, unchanged by this correction)

- **Live = `06425ae`** (Gap 2: Checkpoint C fixed-split entry + payment-rule panel). CI + Deploy green; health `ok`; tree clean, `main == origin/main`; owner totals unchanged throughout (**-23,232.08 / 5,100**).
  - Gap 1 (1099 tagging storage) and both H2 schema steps (1099 tagging; `DebtSplitBatch`) applied 2026-12-08 with guards reapplied and totals identical. See commits `8e93196`, `4372a2b`, `da8f69c` (CI gate-3 fix), `06425ae`.
- **Flags on (Fly-verified):** `TAX_1099_ENABLED=1`, `LEDGER_SPLITS_ENABLED=1`, `MCP_TAX_CLOSE_ENABLED=1`, `MCP_DIRECT_APPROVAL_ENABLED=1`. `INBOUND_RECEIPTS_ENABLED` unset. MCP catalog: 94 backoffice tools (reconnect after flag/tool changes; retry first timeout).
- **Prod surfaces deployed but unused** (owner-scoped): 0 transactions dated 2026; 0 categories tagged `is1099Trackable`; 0 payee `networkDisposition` overrides; 0 `DebtSplitBatch` / `DebtPaymentRule` rows; 0 TINs stored. Only `TaxClose` = 2025 DRAFT ×1. This is expected — see the goal below.
- **H5 so far:** splits MCP tie-out passed (browser drawer pass still owed/deferred); no other track has had its real-data H5.

## The goal now: build the container

**Not:** import Dad's real 2026 data, link payees, chase W-9s, or enter debt balances this week.
**Yes:** be ready for whatever arrives, in whatever shape, in ~1 week.

"Ready" means, concretely:

1. **Every intake path the material will use is proven on synthetic/edge fixtures** (disposable PG suites + UI passes), including: bank CSV/Excel/PDF import (structure detection, mixed formats, locked-period rows skipped and reported); debt material → anchored balances or owner-entered fixed splits via the payment-rule panel; vendor/W-9 material → classifications, addresses and status worklists (e.g. `UNLINKED_PAYEE_REVIEW`) with **no real TINs**.
2. **Preview-first, quarantine-don't-guess:** anything ambiguous, unmatched or partially understood lands in a visible exception/worklist with counts and dollars; dry runs leave totals unchanged. Nothing arriving writes silently.
3. **Browser verification passes owed:** splits drawer Save/Remove round-trip; debt payment-rule panel (anchored preview + FIXED grid → propose → review page); 1099 tagging toggles + payee payment-rule select. Use fixtures/small reversible rows; record results.
4. **Arrival runbook is written down** (per material type: import → scope → preview nextActions → owner review → apply → freeze/workbook; statement/W-9 intake → classify → worklist → H5), including what happens when files are incomplete, duplicated, or in unexpected formats.
5. **Checkpoint F items that are pure build hygiene** may proceed (full gate sweep on synthetic fixtures, doc-lag cleanup); F's real-data reliance items wait for arrival.

## When Dad's material arrives (staged, per type)

1. Stage files/documents privately; record provenance (source, date received, format).
2. Import/preview into **reviewable** state only — exceptions and unmatched items listed, nothing silently applied.
3. Owner reviews previews/worklists in the app (attended where required); corrections are owner decisions.
4. Apply in reviewed batches; re-run parity/totals checks after each step.
5. **Then** H5 per track (1099 with the preparer — "potentially reportable" only; debt real-debt round-trip), then Checkpoint F formal closeout for reliance.

The hard dates remain downstream gates, not current tasks: **1099 report usable 2027-01-15; forms due 2027-02-01** (owner/preparer files externally; the app never files or sends the CSV).

## Unchanged gates (do not let the reframe erode these)

- **Rotate the Neon credential before the first real TIN is stored.** TIN entry app-only, last-4 display, MCP `tinStatus` only. No prod TIN exists yet.
- **Never push / deploy / set Fly secrets / run prod DDL without explicit owner approval** (Neon MCP prepare → temp-branch rehearsal → owner-confirmed `complete_database_migration(apply_changes=true)` → guards reapplied; never `prisma db push` to prod). Pushing `main` triggers CI **and** Deploy independently — verify both + `curl https://backoffice.cv/api/health`; never `fly logs`.
- Node 20 via nvm; component cap 400 lines; new Transaction readers classified in the aggregation inventory; new pages need capability sidecars; MCP docs/parity exact.
- Multi-tenant prod (7 users): agent surfaces owner-scoped; never surface other tenants' rows.
- **Track D (direct bills + email-in): DECIDED 2026-12-09 — owner pulled D into container scope now** (supersedes the 2026-12-08 deferral). D1/D2 are now part of the build-readiness tranche: prove them on synthetic fixtures, tree-only, `INBOUND_RECEIPTS_ENABLED` stays off until its own gates/H4. Prod schema steps for D (`Bill.userId` multi-step etc.) still require the normal per-step owner approvals (H2) — the pull-forward authorizes building/proving the container, not prod DDL, push or flag enablement.

## Known doc lag (clean at Checkpoint F)

Roadmap tracker + Checkpoint E report still contain superseded lines (e.g. "flag off", F1 fix "unpushed" — actually deployed v332; `TAX_1099_ENABLED=1` live since 2026-12-08). The 2026-12-09 focus boxes in PRD/SDD/roadmap and this handover are the current intent where they conflict with those older lines.

## Session outcome (2026-12-09, build-readiness session)

- **Owner decisions recorded:** Track D pulled into container scope (above); docs reframing committed locally as `06661bd` (not pushed — pushing `main` deploys, still needs explicit approval).
- **Fixture/gate sweep (baseline at `06425ae`, local disposable PG 17):** lint 0 errors; unit 1363 green; splits 10 / tax1099 6 / debt-splits 8 / obligations 5 / ledger 31 / property 17 / statements 16 green; allocation+phase-one 13/14 (sole failure: local PDF byte-equality artifact, pre-existing). Local-note: `psql`/`pg_isready` over TCP are very slow in this sandbox (minutes); Node `pg` and Unix-socket `psql` are instant — use the socket for admin, TCP only for Node suites.
- **Checkpoint D built tree-only** (direct bills D1 + email-in D2, flag off, no prod DDL): see `docs/checkpoint-d-phase-two-report.md`. New suites: obligations 6 green, inbound 8 green; full unit 1373 green; build + `validate:sql` green. One real bug caught by fixtures: address tokens must not be lowercased (local-part case preserved).
- **Still owed:** H2 prod DDL for D (owner approval per step), H1 Resend receiving/MX + webhook secret, browser passes (splits drawer, debt panel, 1099 tagging, D1 modal, D2 panel), arrival runbook per material type, then real-data entry/H5/F when Dad's material arrives (~1 week). Nothing pushed; prod untouched (health `ok`, totals unchanged).

## Continuation session outcome (2026-12-09, later — supersedes the "nothing pushed" line above)

- **Owner decisions:** approved push of the 3 local commits; D2 H1 deferred (fixtures only, flag stays off); browser passes next.
- **Push:** `06425ae..10e6a3f` to `origin/main`; CI `48270648466` success (incl. new inbound suite), Deploy `48270648676` success, health `ok`, totals unchanged.
- **Incident + fix:** the deploy landed D code before H2 DDL → proven `P2022` (`Bill.userId`, `Receipt.source` missing) on full-row bill/receipt reads, reproduced on a disposable old-schema PG. Owner approved H2; `docs/sql/checkpoint-d-prod-expand.sql` (21 statements) rehearsed on temp branch `br-falling-band-alb0a1br`, applied as migration `f919c1e9-8202-4328-bb42-bb13a8e8be63`, verified in `information_schema`; guards reapplied (period-lock → ledger-view → split-sum; view parity 16,422 = 16,422); owner totals byte-identical (`-23,232.08 / 5,100`). Prod DDL state for D now matches code; D2 still inert (flag off).
- **Next:** browser passes (splits drawer, debt panel, 1099 tagging/payee-rule, D1 bill modal — D2 panel fixture/preview only while H1 deferred), then arrival runbook. See `docs/checkpoint-d-phase-two-report.md` Evidence.

## References

- PRD/SDD current-focus boxes (top of each file) · `docs/roadmap-accounting-depth-phase-two.md` (checkpoints A–F, gates H1–H5, §6 intake checklist for arrival)
- `docs/checkpoint-c-phase-two-report.md`, `docs/checkpoint-e-phase-two-report.md`, `docs/checkpoint-b-phase-two-report.md`, `docs/h5-splits-review-2026-12-08.md`
- Session start: `cd ~/backoffice-ai && git status --short --branch && git log --oneline -3 && curl -sS https://backoffice.cv/api/health`
