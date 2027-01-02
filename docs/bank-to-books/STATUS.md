# Bank-to-Books — current state

**1 January 2027.** The R5 release includes the Rules Health inventory
fix (`7938477`) and Payee rules in Monthly Review. It follows `e455ed5`
(R4 read-only Rules Health) and `a73b3b7`
(`fix(h2b): classify FinanceExportSnapshot as append-only and record prod
migration`; CI `52754585419` success, Deploy `52754585362` success), on top
of `b97beb2` (`feat(h2b): immutable saved accountant handoffs and
preview-to-save UI`) and `2de4929` (RD-2 issued statement immutability
guards + H2b SDD; CI `52732069919` success, Deploy `52732069961` success),
which contains `361e062` (the two `<Link>` lint-error fixes for `283ea4e`;
CI `52730134948` success, Deploy `52730135053` success) and `283ea4e`
containing `30b5715` (R3 Payee rules, H1 operating expense drill-down,
import UX). H2b is applied to production Neon and deployed cleanly:
migration `20261230000100_finance_export_snapshot` was applied on
2026-12-30 (owner-approved; see
[H2b production deployment](#h2b-production-deployment) and
[verification basis](#verification-basis)).

## Authority and next action

**Release:** [Fly deployment 53186119359](https://github.com/takingbackfunday/backoffice-ai/actions/runs/53186119359)
succeeded for `e455ed5`. [CI 53186119339](https://github.com/takingbackfunday/backoffice-ai/actions/runs/53186119339)
failed only because the inventory omitted `app/api/rules/health/route.ts`.
`7938477` classifies the bounded parent-level import simulation as exempt
from split aggregation. Verify CI and Fly together on the R5 release SHA.
H2b Phases 1–4 are deployed: the
`20261230000100_finance_export_snapshot` migration was applied to Neon
production on 2026-12-30 (owner-approved; Fly web deploy does not apply
Prisma migrations, so the schema change was applied separately).

**Next action:** Review availability remains controlled by the existing
Review pilot and rules flags. A deploy does not establish live availability.
Workbook-to-statement tie-out remains deferred to v2. Live P0 and native
connections remain paused. The prior one-off account lookup grants no
continuing access.

**Rules update · 1 January (RD-5).** [Rules Health and Payee rules in Monthly Review](../proposals/prd-bank-to-books.md#rules-backlog)
are documented in [SDD §8](../proposals/sdd-bank-to-books.md#8-rules-backlog).
R4 diagnoses five finding types under `/rules`; scoped change links are still open.
R5 adds **Make Payee rule** to an eligible opt-in Review offer after
a category or assignment change. Owners choose an existing Payee and 1–10
Description variants. Confirmation is separate from the saved correction.
New grouped assignment receipts capture all exclusions server-side; older
receipts retain their recorded exclusions. No migration or flag changes.

## Decision history

On 29 December 2026 Samuel approved Decision 1: the consolidated Bank-to-Books
direction and sequence. Decision 2 then authorized **only local code and test edits**
for R2-v1; that read-only slice was later committed locally in RC-2.
The approved direction is: operational verification as
P0 (separately authorized); R2-v1 read-only Tax Close transfer review as the next code
increment; R2-v2 confirm only after the unmatch/matched-leg policy and scope decision;
R3 import-equivalent previews and Payee assignment without rewriting descriptions; H1
forward evidence enrichment then drill-down; H2b versioned handoff. Native connections
B1–B2, feed-specific I1–I2 including package 2C, S1/S2, the dedicated account-month
screen and broad statement expansion remain deferred. See [ROADMAP](ROADMAP.md) for
the sequence and [DECISIONS](DECISIONS.md) for the register.

Decision 3 authorized preparing the [P0 operational verification plan](P0-OPERATIONAL-VERIFICATION.md)
only. The later OPS-3 rehearsal is described below. Decision 4 authorized the local CSV
currency-symbol policy fix only. Decision 5 authorized the local bounded scoped-read
slice only. Both were later committed locally in RC-2. Decisions 6–8 settled R2-v2 planning prerequisites:
Tax Close-only scope (R2-3), a narrow editable-close unmatch before confirm (R2-4),
and blocking amount/date/account edits on matched legs until unmatch with readers
still fail-closed (R2-5). Decision 9 authorized the R2-v2 prerequisite slice locally
and Decision 10 widened it to atomic Serializable edit-path guarding and PostgreSQL
tests. On 29 December Samuel approved the revision safeguard and continuation of
owner-facing recovery locally, then approved selective staging and a local commit of that
27-path slice. Samuel separately approved automatic web deployment and the push.
**PLAN-6 is on `main` as `d009748`** (see [verification basis](#verification-basis)):
owner-facing saved-match review and unmatch for editable DRAFT/NEEDS_REVIEW closes,
atomic matched-leg amount/date blocking in app PATCH and MCP `update_transaction`,
`accountId` rejection on both surfaces, a required current close revision for new
`apply_movement_match` writes with read-only exact replay and returned
`closeUpdatedAt`, strictly increasing close revisions, accurate finalized/locked
guidance, and PostgreSQL race/unmatch tests.
Independent Muse Ember 1.1 adversary and separate verifier returned PASS after two
initial blockers were fixed and re-reviewed: Transactions inline-edit errors now
surface the server guidance, and close edits use Serializable retry against final
approval. This release added recovery, not transfer confirmation.

**[P0 V3 — local PostgreSQL 17 rehearsal](P0-OPERATIONAL-VERIFICATION.md#local-postgresql-17-rehearsal)
passed and the disposable cluster was removed (OPS-3).** The live privilege recount
and pooled runtime checks remain open. Samuel approved [outcome-based local
execution](DECISIONS.md#execution-policy): carry one approved outcome through
local verification and cleanup. V3 local work is complete.

**RC-2 web deployment and CI succeeded for `fd67401` on `main`.** It matches the
[tested PLAN-2/4/5 candidate](#local-release-assessment). Samuel separately approved
the automatic Fly.io web deployment and the push. See [recorded rollout](#recorded-rollout).

**PLAN-6 web deployment and CI succeeded for `d009748`.** Samuel subsequently approved
R2-v2 confirmation locally and the [four read-only reviews](DECISIONS.md#execution-policy).
**Confirmation shipped as `05fb0f8`.** [Web deployment and CI](#recorded-rollout)
both passed. The [attended POST](../../src/app/api/finance/tax-close/%5BcloseId%5D/movements/confirm/route.ts)
confirms one exact pair from an editable close. A five-day scan binds both visible
entries and refund warning to the close revision. Before creating a match the server
rechecks uniqueness in both directions, splits, reviewed evidence, locks and
allocations in the write transaction. Samuel approved the 15-path commit, push and
web deploy, then directed the next leg with subagent swarms. Native connections
and further P0 execution remain paused.

## Local feature commit · `30b5715`

**R3, H1 and import UX** were implemented and verified under EXEC-2. See the
[execution register](DECISIONS.md#execution-policy) for the subsequent local commit.

**R3.** The first slice shares [import facts](../../src/lib/rules/import-fact.ts)
between Upload, Monthly Review and a second, explicitly labeled comparison in
scoped saved-rule previews. Historical evaluation retains the current linked Payee
and tags. A merchant is typically a Payee; different statement descriptions can
refer to the same Payee. **Option 1 (RD-4):** keep the existing single, editable
Description as imported. Use Payee for the recognizable name and Notes for context.
After editing a Payee in Transactions, choose **Make rule** to preview up to ten
Description variants, priority, competing winners and changed fields. Only an
explicitly edited category can accompany the Payee. The [save route](../../src/app/api/rules/payee/route.ts)
requires confirmation against the preview. It edits no historical transactions.

**H1.** In Financial Statements → Review, expand an operating expense group and
choose a category. **Inspect expenses** opens a saved revision separately. Signed
contributions tie to the category; partially represented entries withhold parent
details and links. Previously unrecorded evidence stays unavailable. See the
[statement contract](../specs/sdd-interim-financial-statements.md#9-app-surface).

**Upload.** Preview names the suggested Payee. A changed automatic suggestion
requires a fresh preview before the browser can import. Incompatible signed batches
get separation guidance; ordinary mixed uploads stay available. Completion
distinguishes a successful import or zero additions from an unavailable bank check.

No migration or flag change accompanies this commit. The pre-existing
`e2e/smoke.spec.ts` edits are outside scope. The five living documents and five
additional SDDs belong to the documentation consolidation, not the feature commit.

## H2b production deployment

H2b Phases 1–4 shipped in `b97beb2` (`feat(h2b): immutable saved accountant
handoffs and preview-to-save UI`), followed by `a73b3b7`
(`fix(h2b): classify FinanceExportSnapshot as append-only and record prod
migration`); push range `2de4929..a73b3b7` on `main`. Production migration
`20261230000100_finance_export_snapshot` was applied to Neon production
(`steep-frost-95906057` / `neondb` / `br-lingering-tooth-aln5sbf3`) on
2026-12-30 (owner-approved) via temp-branch rehearsal
(`br-weathered-dream-alethqb4`, auto-deleted) and
`complete_database_migration`: 15/15 finished migrations in
`_prisma_migrations` (`finished_at = 2026-12-30T12:56:24.569Z`, checksum
`0aaee3c8aba5e60e049d0cc916fe0c2c412c746d7ff5275f6a95e0bd474f02ba`).
Append-only grant: `backoffice_app` has `SELECT, INSERT` only on
`FinanceExportSnapshot` (matching `docs/sql/app-baseline-grants.sql`); no
`UPDATE`/`DELETE`, no `backoffice_operator` or `PUBLIC` access. GitHub
Actions on `a73b3b7`: CI run `52754585419` — `completed / success` (7m31s);
Deploy to Fly.io run `52754585362` — `completed / success` (4m17s). See
[verification basis](#verification-basis).

- **Phase 1 (builder hardening):** `FINANCE_EXPORT_BUILDER_VERSION = 'h2b-1'`,
  early 50k check before `flatMap`, numeric `t: 'n'` money cells in
  Transactions/Summary, Coverage Builder version row.
- **Phase 2 (schema + service):** `FinanceExportSnapshot` model + tracked
  migration `20261230000100_finance_export_snapshot` (applied to Neon
  production on 2026-12-30, owner-approved; see above).
- **Phase 3 (API routes):** `POST /api/finance/accountant-export/preview`,
  `POST /api/finance/accountant-export` (hash-bound save; existing `GET`
  untouched), `GET /api/finance/accountant-export/saved`,
  `GET /api/finance/accountant-export/saved/[id]` (exact stored bytes +
  integrity hash check + security headers); canonical `projectId` naming with
  deprecated alias canonicalized via `normalizeProjectFields`.
- **Phase 4 (Saved versions UI):** `SavedAccountantHandoffsSection` mounts
  `SaveAccountantHandoffForm` for preview and save. Existing versions are
  download-only with the non-statement warning always visible.

## Local release assessment

29 December 2026, `87a612b` plus isolated working-tree source changes. RC-1
identified three regressions and an owner-recovery gap. RC-2 addresses the
first three locally. See [checks](#verification-basis).

| Slice | Recommendation and evidence |
|---|---|
| PLAN-2 · read-only Tax Close | **Fixed locally.** The [review](../../src/components/tax-close/movement-proposal-review.tsx) requests refresh and rescan if any match lacks either leg. No partial list, raw IDs or save action. Legacy, one-sided and current responses covered. |
| PLAN-4 · currency symbols | **Fixed locally.** [Extraction](../../src/lib/source-statements/extraction.ts) checks separated currency codes in both mapped money headers, including an unused side. `Debit CAD` / `Credit CAD` with `$` amounts and `Currency` USD now yields `INVALID:CAD,USD` and unverified evidence. Matching USD/CAD controls retain the original signed amounts. |
| PLAN-5 · bounded reads | **Fixed locally.** [Discovery](../../src/lib/source-statements/read-checks.ts) intersects full observed spans before the shared 200-batch limit, even across gaps. [PostgreSQL coverage](../../src/lib/source-statements/check.postgres.ts) shows one relevant delivery out of 201 with its difference intact; selecting all 201 fails explicitly. Post-commit and receipt retry comparisons no longer inherit scoped ledger or repair limits. |
| PLAN-6 · matched-leg guards and recovery | **Pushed as `d009748`.** [Edit refusal](../../src/lib/transactions/movement-edit-guard.ts) gives accurate guidance; owners reach saved-match unmatch through [Tax Close recovery](../../src/components/tax-close/movement-match-recovery.tsx) and its attended routes. Delayed apply replay is refused by the revision check. The [transaction-row fixture](../../src/components/transactions/rows/transaction-row.test.ts) is fixed. |

RC-2 differs from baseline in **23 `src` paths**: 8 for PLAN-2, 5 for PLAN-4
and 10 for PLAN-5. It includes both new `movement-proposal-review` files and the
USD/GBP formatted CSV fixtures. Only proposal hunks from the three mixed files
were included. PLAN-6, documentation, packaging and smoke edits were excluded.

The verified staged RC-2 content digest is
`9a0aa4884b212d7faf4f750be7c51dfca5e266233b90799770dd7ad011d1aab5`.
SHA-256 over the 23 changed paths sorted by repository-relative path, each encoded
as UTF-8 path + NUL + lowercase hex SHA-256 of exact candidate file bytes + LF.
Staging verification: 19 modified and four new paths; 838 insertions, 166 deletions.
Only proposal hunks were selected in `service.ts` (6/7), `service-close.test.ts`
(5/12) and `finance.test.ts` (3/7), counted with zero context. Direct index
blob verification matched the tested digest; no extra paths, file deletions,
mode changes or whitespace errors. Working files and HEAD were preserved.

29 December local commit: `fd674016e1401256df9954ad10da702b83796ee0`, sole parent
`87a612b`. The pre-commit index and committed diff matched exactly, including
the digest above. The index was clean after commit. Before the milestone doc
updates, the unstaged patch and file bytes and modes for all 20 unstaged tracked
and 11 untracked paths matched the pre-commit snapshot. No local RC-2 suite rerun.

29 December PLAN-6 commit: `d009748882faf2a9383475db3053d150bf4558f1`, sole parent
`fd67401`. Samuel approved selective staging and a local commit only. Exactly 27
paths were staged (19 modified including `docs/finance-mcp.md`, eight new) and
`git diff --cached --check` passed with no deletions, renames or mode changes.
Every staged path had no residual unstaged diff, and each committed blob matched
the SHA-256 of the tested working-tree file recorded immediately before staging.
The index was clean after commit. All 22 non-slice dirty/untracked paths, including
the five `docs/bank-to-books/*` living documents and five SDDs, retained their
pre-commit status and exact bytes before milestone documentation updates. No suite rerun
at commit time. See [recorded rollout](#recorded-rollout) for the later push.

## Implemented in the repository

| Workstream | What the code covers | Evidence |
|---|---|---|
| C1 | Mutually unique debit receipt links, ambiguity detection and locked recheck | `8c52af1` · [matcher](../../src/lib/receipt-matching.ts) |
| C2 | Confirmed atomic deletion of owned entries, blocker reporting and refresh before retry | `5fd26c9`, `70673c3` · [integration cases](../../src/app/api/transactions/bulk-delete/route.postgres.ts) |
| C3 | Partial movement amounts, remaining gross activity and issue blockers | `a658700` · [classification](../../src/lib/financial-statements/classify.ts), [readiness](../../src/lib/financial-statements/readiness.ts) |
| M1–M5 | Account/month links and totals, evidence basis, exact receipts and read-only Tax Close period preview on existing screens | `5639e62` · [coverage](../../src/lib/domain/coverage-tier.ts), [preview tests](../../src/components/tax-close/period-reconciliation-summary.test.tsx) |
| F1 | Tracked source storage, evidence guards and retention policy | `6d39618` · [policy](../../src/lib/source-statements/policy.ts) |
| F2–F3 | Signed CSV preview, atomic capture, restricted role check, read-only comparison after commit | `ff69d42` · [import tests](../../src/lib/source-statements/import.postgres.ts), [evaluator cases](../../src/lib/source-statements/evaluate.test.ts) |
| F4 | Recheck in Transactions, Review and Tax Close; opt-in replacement without ledger edits | `1df4646` · [return-visit cases](../../src/lib/source-statements/read-scoped-checks.test.ts) |
| R1a/b | Same-line split filters, per-currency portions and saved URL-backed views that block missing scope | `66e2e59`, `b535d8d` · [filters](../../src/lib/transactions/query.test.ts), [views](../../src/lib/transactions/saved-views.test.ts) |
| R2a | Split ambiguity, close-scoped write guards, replay, revision and race handling | `a158331` · [writer cases](../../src/lib/tax-close/movement-write.postgres.ts) |
| R2a-3 | Reader parity; distinguish repeated reads from conflicting matches; note skips when both legs are in scope | `46eea16` · [reader cases](../../src/lib/financial-statements/load.test.ts) |
| R2-v1 | Read-only Tax Close transfer-proposal review: both legs' account name/reference, date, description, signed amount/currency, kind and remainder; no write path; MCP output contract unchanged | `fd67401` · [review component](../../src/components/tax-close/movement-proposal-review.tsx), [enrichment](../../src/lib/tax-close/service.ts), [tests](../../src/components/tax-close/movement-proposal-review.test.tsx) |
| R2-v2 prerequisites and owner recovery | Owner-facing saved-match recovery for editable DRAFT/NEEDS_REVIEW closes: GET details and DELETE unmatch with `expectedUpdatedAt` CAS, finalized status/snapshot refusal, period-lock checks and strictly increasing close revision; Serializable retried close edits against final approval; new `apply_movement_match` writes require the reviewed revision while exact replays remain read-only and return `closeUpdatedAt`; atomic Serializable matched-leg amount/date edit guard in app PATCH and MCP `update_transaction` with visible server guidance in Transactions; `accountId` rejected on both surfaces; readers stay fail-closed | `d009748` · [service](../../src/lib/tax-close/service.ts), [recovery UI](../../src/components/tax-close/movement-match-recovery.tsx), [routes](../../src/app/api/finance/tax-close/%5BcloseId%5D/movements/route.ts), [guard](../../src/lib/transactions/movement-edit-guard.ts), [PostgreSQL tests](../../src/lib/tax-close/movement-write.postgres.ts), [route tests](../../src/app/api/transactions/[id]/route.test.ts), [MCP tests](../../src/lib/mcp/finance.test.ts) |
| CSV currency symbols | One recognized explicit code can confirm compatible symbols. Bare `$`/`£` and conflicting mapped declarations fail closed; `€` retains its EUR mapping. | `fd67401` · [extraction](../../src/lib/source-statements/extraction.ts), [tests](../../src/lib/source-statements/extraction.test.ts) |
| Bounded scoped reads | Caps of 200 active batches, 20,000 statement lines, 10,000 ledger rows and 10,000 repair candidates; exceeding any returns one explicit failed scope-limit check and never a partial pass; owner UI explains the limit | `fd67401` · [reader](../../src/lib/source-statements/read-checks.ts), [constants](../../src/lib/source-statements/check.ts), [tests](../../src/lib/source-statements/read-scoped-checks.test.ts) |
| H2a-1/2 | Count parent receipt evidence once or withhold it; bill/payment flags repeat on fully included split lines and are withheld on partial scope; optional business-only workbook | `d0f09c6` · [export cases](../../src/lib/mcp/finance-report.test.ts) |
| Operational protections | Atomic grant sync, original root handover guard, source-evidence account deletion explanation and operator purge runbook | `888df82`, `bc3e102`, `87a612b` · [grants](../../src/lib/source-statements/grants.postgres.ts), [account tests](../../src/lib/accounts.postgres.ts) |

## Completion boundaries

- The dedicated account-month screen is deferred. The owner waived the walkthrough;
  no time saving has been measured. M3 uses existing close lines or eligible captured
  CSV evidence. An upload does not create formal reconciliation.
- R2 has safeguards and a proposal endpoint. R2-v1 read-only review is deployed
  in `fd67401` (human-readable both-leg candidate pairs). Commit `d009748`
  completes the Decision 9/10 R2-v2 prerequisite slice plus owner recovery:
  saved-match review and attended unmatch routes/UI for editable closes, atomic
  matched-leg amount/date edit guards in app PATCH and MCP `update_transaction`
  (notes/category edits preserved, `accountId` rejected), and the strict revision
  safeguard for new `apply_movement_match` writes. R2-v2 confirmation in `05fb0f8`
  uses the same writer with additional browser-only checks. No MCP unmatch tool.
- Local R3 uses existing Payees and the editable Description. Local H1 covers
  operating expense categories, not interest or non-cash statement items.
  H2b Phases 1–4 are deployed in `b97beb2` (with grant
  classification/migration record in `a73b3b7`; production migration applied
  2026-12-30); the live workbook still reads live data, while saved versions
  download exact stored bytes.
- File deduplication is not cross-source I1–I2. The [29 Dec Port](../proposals/sdd-bank-connections-actual-port.md)
  is design complete only. No native adapter, verified bank coverage, provider permission
  or pilot is established. See [settled provider choices](DECISIONS.md#native-bank-connections).
- S1 contractor instalments and S2 net deposits/fees remain conditional.
  See [remaining work and dependencies](ROADMAP.md).

## Recorded rollout

These are dated records, **not current production observations**. A code commit,
a successful deployment and a successful owner workflow are separate claims.

| Evidence date | What the record supports | What it does not establish |
|---|---|---|
| 23 Dec | [Bank Account migration and v396 record](../migrations.md). `0647464` is already an ancestor of `87a612b` via `ee6f47b`. | No pending merge inferred from old handovers; ancestry alone cannot prove runtime contents. |
| 27 Dec | Increment 1 records interval coverage enabled. | This is a different switch from CSV capture. |
| 28 Dec | [F1 migration and guard installation](../migrations.md) with capture still off. Initial privilege rehearsal exposed excess access; corrected synthetic pooled rehearsal recorded 6/6 after the grant fix. | Synthetic success did not test real user imports or the full live privilege matrix. |
| 28 Dec | Cutover record reports web and attended worker switched to restricted app access, then global web CSV checks enabled (Fly releases: web v413, worker v14). The planned owner-only pilot was skipped. | No per-owner rollout proof, separate native worker login or independent verification of the full cutover. |
| 29 Dec | Follow-up records successful GitHub Actions workflows CI #264 and web Deploy #413 at `87a612b`, including the blocker explanation. This supersedes the earlier local-only report. | Workflow number is not an image version or rollback target. No native connection deployment or new worker job is implied. |
| 29 Dec | RC-2 `fd67401` pushed to `main`. [Web deployment](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52578770812) succeeded: capabilities check, image build, standalone smoke check and Fly.io deploy. [CI](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52578770686) independently succeeded (`lint-test-build`, same full SHA). | No worker deployment or live owner-workflow checks. |
| 29 Dec | PLAN-6 `d009748` pushed to `main`. [Web deployment](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52620237278) succeeded, including the Fly image deploy step. [CI](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52620237444) independently succeeded for the same full SHA. | No worker deployment, live owner-workflow checks or R2-v2 confirmation release. |
| 29 Dec | R2-v2 `05fb0f8` pushed to `main`. [Web deployment](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52623872224) succeeded, including capabilities check, image build and Fly deploy. [CI](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52623872343) succeeded for the same full SHA. | No worker deployment, live owner-workflow checks or R3 release. |
| 30 Dec | `30b5715` (R3 Payee rules, H1 operating expense drill-down, import UX) and `283ea4e` (documentation consolidation) pushed to `origin/main`. [Deploy to Fly.io run 52728242574](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52728242574) **succeeded** for `283ea4e` (check-capabilities + build-and-deploy, including Fly deploy). [CI run 52728242553](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52728242553) **failed** at the Lint step for `283ea4e` with two `@next/next/no-html-link-for-pages` errors exposed by the new `/transactions/[id]` route: `src/app/transactions/page.tsx:33` (`<a href="/transactions">`) and `src/app/bank-accounts/page.tsx:47` (`<a href="/transactions">`). Local fix switching both to `next/link` `Link` shipped in `361e062` (next row). | No worker deployment or live owner-workflow checks. CI for `283ea4e` itself remains failed; the `361e062` fix restored green CI/Deploy (next row). |
| 30 Dec | `361e062` (fix the two `<Link>` lint errors from `283ea4e`) pushed to `main`. [CI run 52730134948](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52730134948) **succeeded** and [Deploy to Fly.io run 52730135053](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52730135053) **succeeded** for `361e062`. | No worker deployment or live owner-workflow checks. |
| 30 Dec | `2de4929` (RD-2 issued statement immutability guards + H2b SDD) pushed to `main`; `main` synced with `origin/main` at `2de4929`. [CI run 52732069919](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52732069919) **succeeded** and [Deploy to Fly.io run 52732069961](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52732069961) **succeeded** for `2de4929`. | No worker deployment or live owner-workflow checks at that point; H2b followed in `b97beb2`/`a73b3b7` (next row). |
| 30 Dec | H2b `b97beb2` (`feat(h2b): immutable saved accountant handoffs and preview-to-save UI`) and `a73b3b7` (`fix(h2b): classify FinanceExportSnapshot as append-only and record prod migration`) pushed to `origin/main` (range `2de4929..a73b3b7`). Production migration `20261230000100_finance_export_snapshot` applied to Neon production (`steep-frost-95906057` / `neondb` / `br-lingering-tooth-aln5sbf3`) on 2026-12-30 (owner-approved; temp-branch rehearsal `br-weathered-dream-alethqb4`, auto-deleted, then `complete_database_migration`; 15/15 finished migrations, append-only `backoffice_app` `SELECT, INSERT` grant). [CI run 52754585419](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52754585419) **succeeded** (`completed / success`, 7m31s) and [Deploy to Fly.io run 52754585362](https://github.com/takingbackfunday/backoffice-ai/actions/runs/52754585362) **succeeded** (`completed / success`, 4m17s) for `a73b3b7`. | No worker deployment or live owner-workflow checks. |

The cutover record describes bundled approval and self-verification. Do not repeat that
process. Require separate owner approval and independent evidence at each future gate.
The later cutover supersedes earlier “off” instructions as a historical observation;
the [code default](../feature-flags.md) is still off. Recheck before relying on live state.

## Known limits and outstanding checks

| Area | Evidence gap or failure mode |
|---|---|
| Real use | 2 Jan: an attended N26 job reached sign-in but the viewer stayed on startup. Cancellation stopped the browser without a capture. The cause of the live stall, worker runtime identity, complete export and authenticated CSV import remain unverified. [Viewer recovery](../bank-import/SDD-agent-bank-import.md) passed 369 worker/library/API tests and 9 synthetic Chrome cases locally, plus TypeScript and targeted ESLint. This does not close P0. |
| Mixed uploads | Attended artifacts are outside capture. The mapper in `30b5715` prevents incompatible signed capture submissions before commit. Unsigned mixed files can import without automatic comparison. Statement totals in a file remain a separate check. |
| CSV constraints | Signed previews expire after 30 minutes and have file, size, row, currency, precision and period limits. Refresh stale previews. Capture failure rolls back the import; evaluator failure after commit does not. The currency scanner recognizes separated codes, not every bank abbreviation or concatenated label. |
| Return visits | [Scoped reads](../../src/lib/source-statements/read-checks.ts) fail closed above 200 intersecting active batches, 20,000 statement lines, 10,000 ledger rows or 10,000 repair candidates. Each selected delivery is checked in full; narrowing cannot shrink a single oversized delivery. The 15-second timeout remains; live latency and memory remain unmeasured. |
| Erasure | No self-service purge. An account blocker is not erasure authority. Confirm the operator access path, backup window and external erasure replay before a separately approved purge or restore. |
| Recovery | No proven full rollback drill. Recovery access custody and operator readiness remain unverified. Do not reuse the retired worker image or its old access; the recorded fallback is stopped worker and checks off, subject to approval. |
| Privileges | Direct local PG17 recount passed. Live classification and effective rights, pooled identities, writer drain, worker access and old-image containment still lack independent proof. |
| Transfers | A historical first-use deadlock recovered via bounded retry; do not claim deadlock freedom. Close deletion now locks the close; the [two-order race test](../../src/lib/tax-close/movement-write.postgres.ts) covers deletion after save and deletion before save. A saved match can still disappear with its close. The [report](../../src/lib/tax-close/report.ts) flags conflicting allocations as unresolved; review concurrent allocation writes before widening matching. |
| Exports | Unknown roles cannot qualify for business scope; do not assume they appear in unresolved totals. Expanded-row limits do not prove a separate cell bound. In H2b (`builderVersion = 'h2b-1'`, deployed in `b97beb2` with grant/migration record in `a73b3b7`), money cells in Transactions, Summary and the pivots are numeric (`t: 'n'`) and the 50,000-row check runs early, before row-building (`flatMap`); pivot growth is uncapped. |
| R2/R3 recovery | `d009748` adds attended recovery and matched-leg edit safeguards. `05fb0f8` adds confirmation. `REVIEW_RULES_ENABLED` is default-off; `rawDescription` currently equals `description`. [Upload](../../src/app/api/upload/route.ts) and [Review](../../src/lib/domain/review-rules.ts) evaluate without a saved payee or tags. [Historical preview](../../src/app/api/rules/preview/route.ts) keeps ledger facts. Local [saved-rule simulation](../../src/lib/mcp/saved-rule-simulation.ts) compares both bases. The [import](../../src/app/api/transactions/import/route.ts) stores `rawData`, not a dedicated immutable merchant description. |
| Statement snapshots | Only new snapshots include expense evidence. Older revisions can show recorded amounts, not missing evidence. `2de4929` (RD-2) blocks edits to `ISSUED` sets (`updateSet`, `saveVarianceNotes`, `setWaivers`) and blocks force-deletion when issued snapshots exist (409; erasure-only), with no silent `ISSUED` -> `DRAFT` demotion. MCP statements catalog over-advertises the owner allow-list, but per-call access fails closed. |

For any operational follow-up use [roles and recovery](../source-statement-roles.md)
and [evidence purge](../source-statement-evidence-purge.md). Do not turn these gaps
into live tests without a new request and target-specific approval.

## Verification basis

Rules (1 January 2027, local):

- R4: inventory, evaluator, route and Chrome panel tests passed (60/60).
  This verifies the local fix, not a rerun of the failed GitHub workflow.
- R5: 36 unit/route checks, 69 Review browser cases and 50 disposable PG17
  cases passed, plus the Transactions Payee browser suite. All 15 tracked
  migrations and SQL guards were applied locally. TypeScript, targeted lint,
  project naming and capabilities passed. Tests cover scope and ownership,
  required assignments, excluded matches, stale previews, retry and future
  imports on another account. No live data, flag rollout or production smoke test.

R3 Payee rules, H1 expenses and Upload (30 December 2026, `30b5715` on `05fb0f8`):

- **4,033/4,033** Vitest tests across 341 files, including Chrome suites. The
  first run flagged a missing page in the [parity inventory](../mcp-product-parity.md);
  the corrected inventory passed both the focused check and the final full run.
  TypeScript, changed-source ESLint, the 60-page capability build, project naming
  and whitespace checks passed. Local Node was 22.16.0; the project targets 20.x.
- **107/107** disposable PostgreSQL 17 checks across three suites: 36 ledger and
  saved rules, 50 import/Review/category batches, 21 financial statements. The
  temporary clusters were stopped and removed. No new migrations.
- [Chrome + PostgreSQL](../../src/lib/import.postgres.ts) changed a rule after
  preview, verified HTTP 409 with no batch, transaction or import timestamp,
  then saved a two-variant rule through the web API. A fresh preview imported
  both variants outside the sample dates with their original descriptions and
  one Payee. Raw preview echoes retain the direct caller’s explicit choices.
- [Statement checks](../../src/lib/financial-statements/service.postgres.ts)
  covered issue approval after a Payee rename, receipt unlinking and stability of
  the saved revision. [Reader tests](../../src/app/api/finance/statements/%5BsetId%5D/snapshots/%5BsnapshotId%5D/expenses/route.test.ts)
  cover owner access, wrong set, altered content, missing evidence and signed
  split and allocation portions. [Navigation tests](../../src/app/transactions/%5Bid%5D/page.test.tsx)
  reject mismatched bill and work-order links.
- Kimi K3.2 Flash independent adversaries and a separate verifier returned PASS.
  Rechecks covered automatic suggestions that changed after preview, explicit
  edits and clears, late failed saves and withholding evidence on partial entries.
  The combined rule-save-to-upload test above closes the verifier’s coverage gap.
- **63 source paths** (including tests and generated capabilities), digest
  `3f1bcef55d032c4ed649c95e145e8a6b22ae1319d8da93feb95bed94a6998758`
  using the [RC-2 convention](#local-release-assessment). Recomputed from working
  files and staged blobs; both matched. The 64th path is the one-line
  `docs/mcp-product-parity.md` inventory addition for `/transactions/[id]`.
- **Local commit `30b5715f05871b34777f462b289ae696868f557f`**: verified the exact
  staged tree, sole parent `05fb0f8`, 41 modified and 23 new files, clean index
  and whitespace. All 25 excluded paths retained their status, bytes and modes
  at commit time. No expensive suites repeated for unchanged source.
- **CI lint fix (30 December 2026, working tree, pending commit/push):** after
  `283ea4e` deployed to Fly successfully but CI run `52728242553` failed at
  Lint with two `@next/next/no-html-link-for-pages` errors
  (`src/app/transactions/page.tsx:33`, `src/app/bank-accounts/page.tsx:47`),
  both `<a href="/transactions">` were switched to `next/link` `Link`.
  Locally verified: `pnpm lint --quiet` passed (0 errors),
  `node_modules/.bin/eslint src --quiet` passed (0 errors),
  `node_modules/.bin/tsc --noEmit --incremental false` passed (0 errors), and
  `git diff --check` passed on both files.

H2b saved handoffs (30 December 2026, `b97beb2` on `2de4929`; deployed to
production in `a73b3b7`):

- **Vitest (8 files): 173/173 passed** (`finance-report.test.ts`,
  `finance-catalog-contract.test.ts`, `src/lib/finance-export-snapshots/`,
  `src/app/api/finance/accountant-export/`,
  `saved-accountant-handoffs-section.test.tsx`).
- **Disposable PG17 (`test:finance-export-snapshots-postgres`): 15 tracked
  migrations applied** including `20261230000100_finance_export_snapshot`;
  **1 file, 7/7 passed** (end-to-end preview→save→list→download, concurrent
  saves → revisions 1/2 + `P2002` backstop, stale preview 409, byte-identical
  download after edit/delete, hash-mismatch 500, size guard 413, foreign
  404/list exclusion, £70/£30 split privacy/withholding in both orders).
  Cluster stopped and temp dir removed.
- `tsc --noEmit --incremental false`, `pnpm lint --quiet`,
  `pnpm run build:capabilities --check` (60 capabilities),
  `node scripts/check-project-naming.mjs`, and `git diff --check`: all passed.
- Independent non-author adversarial review: **PASS** (no code blockers).
  Noted minor follow-ups: non-statement warning is snapshot-layer only (not
  added to live `buildFinanceExport` warnings), preview→save is API-only in
  Phase 4, `getAccountantHandoffDownload` fetches unused `payload` JSON,
  saved list is unbounded, and `unassigned: false` is treated as omitted.
- Separate read-only verifier: all H2b technical checks **PASS**; flagged
  pre-existing unrelated dirty files `Dockerfile.worker` and
  `e2e/smoke.spec.ts` (28–29 Dec mtimes) to exclude from any H2b commit.

R3 import comparison (29 December 2026, local on `05fb0f8`):

- **3,947/3,947** Vitest tests in 331 files, TypeScript, targeted ESLint,
  project naming and whitespace checks passed. The nine local `src` paths,
  including `src/lib/rules/import-fact.ts`, have content digest
  `e514c25448c11b4bd2da8b823284ee443fc295e24adbdf78831ed60dfb91db7b`.
  The [MCP guide](../finance-mcp.md) and saved-rule design also changed locally.
- [Saved-rule previews](../specs/sdd-mcp-saved-rules.md#shared-evaluation-and-app-behavior)
  reuse one bounded ledger query. The scoped preview digest binds both plans;
  existing scoped previews need refreshing. The [Monthly Review offer](../../src/lib/domain/review-rules.ts)
  also binds displayed competing priorities even when the same rule still wins.
- **84/84** disposable PostgreSQL 17 tests (35 ledger/saved rules, 49 import,
  Monthly Review and category batches), 14 existing migrations. Both temporary
  clusters were stopped and removed. Tests showed a linked Payee can change the
  ledger winner, a priority edit invalidates approval, a later out-of-scope import
  can match the saved rule, and saving leaves the prior transaction intact.
- The [synthetic 18-row comparison](../../src/lib/mcp/saved-rule-simulation.test.ts)
  distinguishes 18 matches, 12 wins and six covered by the named earlier rule.
  Read-only Muse Ember 1.1 review of import/Review parity, independent adversary
  and separate verifier returned PASS. No flag or persistent storage change.
- **Description semantics (RD-4):** Payee assignment leaves Description intact.
  After a manual edit, previews use the current text. The [CSV parser](../../src/lib/csv-processor.ts)
  keeps only the first occurrence of each nonempty header in `rawData`, so it
  cannot reliably reconstruct all original descriptions.

R2-v2 owner confirmation (29 December 2026, `05fb0f8`):

- Full Vitest **3,944/3,944** across 331 files. After the final stale-close copy
  adjustment the [Chrome suite](../../src/components/tax-close/movement-match-recovery.browser.test.tsx)
  passed **7/7**, including cancel, explicit confirmation, refund warning, conflict,
  lost/offline/malformed responses and unmatch. TypeScript, changed-source ESLint
  (zero warnings), project naming and whitespace checks passed.
- The 15 `src` paths (12 modified, three new) have content digest
  `217f161d1e593c9891a8a7b8747e391841f9ee60180b32a1f8de60a3dbfbdb06`
  using the [RC-2 convention](#local-release-assessment). All staged and committed
  blobs matched this digest. Verified the sole parent `d009748`, clean index,
  and all 22 excluded paths byte-identical before milestone updates.
  Outside `src`, only the three living milestone documents differ from the
  pre-PLAN-6 snapshot of the 22 excluded paths.
- **133/133 disposable PostgreSQL 17 tests** across Phase C (57 movement writes
  and 25 other cases), allocations and period locks (37), and final approval
  (14). All 14 existing migrations applied. The initial SQL and period-lock
  checks needed the separate CI `db:guards` step; after installing it on those
  isolated targets all 77 raw queries validated and all lock tests passed.
  The new bulk race fixture needed an explicit synthetic filing owner to make
  the allocation eligible. Temporary clusters stopped and removed.
- [Movement tests](../../src/lib/tax-close/movement-write.postgres.ts) cover
  duplicate confirmations, stale retries after unmatch, label/account/memo/date
  changes, ambiguous and split counterparts, locks, finalization and ownership.
  Both queue orders passed against date edits, manual and batch allocations and
  a synthetic mirror of the CSV import transaction. An earlier competing import
  invalidates the proposal; a later one leaves the confirmed pair intact. A
  card payment excludes both legs and counts the separate purchase once.
- Four read-only Muse Ember 1.1 reviewers returned PASS: backend, owner UI,
  adversary and independent test verifier. Follow-ups covered the expanded races,
  refund warning and response recovery. Exact replay returns the existing match
  without writing or reattributing it. No live owner data was used.

Owner-unmatch recovery and revision safeguard (29 December 2026, `d009748`):

- `tsc --noEmit`, targeted ESLint, the project naming check and diff whitespace
  checks passed. Focused suites passed for the touched service, MCP, API, component
  and browser paths (including 301 tests across the catalog/contract run before the
  final browser expansion and 91 tests across service-close, transaction-row and
  recovery suites after the review fixes).
- The Chrome recovery flow passed 2/2: a confirmed unmatch sends the reviewed
  `expectedUpdatedAt`, removes the saved match after refresh and calls the parent
  change hook; a finalized 409 reloads state and removes the action. The
  transaction-row browser suite passed 39/39: a matched-date 409 now displays the
  server guidance alert while still rolling back with no ledger write.
- Fresh disposable loopback PostgreSQL 17 with all 14 tracked migrations applied:
  **60/60** Phase C (35 movement-write including delayed retry, strict revision
  and owner read tests; 25 phase-c), **14/14** final approval (including the new
  approval-vs-updateTaxClose race in both orders) and **19/19** debt splits passed
  with no skips. Each suite used its own disposable database; the cluster and
  temporary directories were removed.
- The MCP catalog baseline was updated intentionally for `apply_movement_match`'s
  optional `expectedUpdatedAt` field (required for creation, optional for exact
  replay); the catalog contract run passed.
- Full Vitest with `CI=true`: **3,933/3,933** passed across 330 files, including all
  browser suites, no pending tests.
- Independent Muse Ember 1.1 adversary and separate verifier initially found two
  blockers: the Transactions row discarded the guard message, and `updateTaxClose`
  could commit behind a finalized snapshot under RepeatableRead. Both were fixed
  and re-reviewed **PASS**: inline edits parse and display the PATCH error without
  a clearing refetch (browser assertion added); `updateTaxClose` runs Serializable
  with retry and a two-order approval/edit race test asserts one winner. The slice
  was then committed as `d009748` under a separate approval. See [rollout](#recorded-rollout).

PLAN-6 recovery investigation (29 December 2026, local only):

- Updated the transaction-row fixture to model owned row locking and saved-match
  lookup. Chrome **39/39** passed, including a matched-date 409 with UI rollback
  and no write. TypeScript, targeted ESLint and fixture diff whitespace check passed.
- A temporary regression probe on disposable loopback PostgreSQL 17 with tracked
  migrations reproduced **apply → unmatch → identical apply** using the
  [movement fixture](../../src/lib/tax-close/movement-write.postgres.ts). Zero matches
  after unmatch became one new match with a different ID and another revision bump.
  The zero-match assertion failed. The probe and cluster were removed.
- The [writer](../../src/lib/tax-close/service.ts) checks the idempotency key's
  shape but identifies replays by an existing row. The [MCP input](../../src/lib/mcp/tax-close-data.ts)
  cannot distinguish a delayed request from an intentional new application after
  removal. No production incident inferred. This path depends on local unmatch,
  excluded from RC-2.
- Muse Ember 1.1 verifier confirmed the fixture coverage and identified the second
  call as a fresh creation under current semantics. A separate adversary supported
  checking the reviewed revision after exact replay inside every locked retry,
  with a conditional revision bump. Older callers and successive writes from one
  read need explicit handling. No MCP contract or user-facing write change made.

RC-2 local remediation (29 December 2026), isolated PLAN-2/4/5 candidate:

- Full Vitest **3,898/3,898** across 326 files (25 browser suites), no pending
  tests. These counts apply to the isolated candidate, not the working tree
  containing the held PLAN-6 changes.
- 12 failures reproduced before remediation; 159/159 focused tests passed after
  the first fixes. Added controls after adversarial review for ordinary labels
  (`ALL DEBITS`, `Top up`), unsupported codes and plural `Currencies`.
- Seven ingestion and scoped-read suites passed 238/238 in each of
  `America/Los_Angeles` and `Pacific/Auckland`. In the 10,001-row ledger case,
  the scoped read refused overflow; the committed-upload check reported the
  difference with all 10,000 extras. A 10,001-candidate repair case also
  exercised the complete post-commit comparison.
- 149/149 PostgreSQL tests passed with no skips (90 source statements, 47
  Phase C, 12 final approval). All 14 tracked migrations applied and 75 raw
  queries validated on disposable local PG17. Temporary clusters removed.
- TypeScript and source ESLint error check passed. Offline default `next build`
  completed all 140 pages with local font mocks and existing generated files.
  No Docker, live credential, production flag or pooled-runtime check.
- Muse Ember 1.1 non-author adversary, scoped-read reviewer and separate verifier
  found no remaining blocker in scope. Reviews were static; the lead ran the
  checks and verified the candidate against `87a612b` and the working tree.

RC-1 assessment before remediation (29 December 2026): isolated local source variants with
installed dependencies, generated Prisma client and synthetic data only.

- Combined four slices: TypeScript, source ESLint error check and 236 PostgreSQL
  tests passed (Phase C, final approval, allocations, statements, bulk deletion,
  source statements). Vitest excluding `*.browser.test.*`: 3,731 passed, 16 failed,
  all in `transaction-row.test.ts` (it launches Chrome). That suite passed 38/38
  without PLAN-6 and 38/38 in a diagnostic copy with only the two mock methods
  added. This isolates a test incompatibility, not a demonstrated live PATCH failure.
- PLAN-2 + PLAN-4: full Vitest 3,875/3,875 across 326 files, TypeScript and 136
  PostgreSQL tests passed. These tests missed the split-header conflict. With
  PLAN-5 also included, six ingestion suites passed 189/189 in each of Los Angeles
  and Auckland. Temporary synthetic probes reproduced the release findings above.
- PLAN-2 alone: 1,019/1,019 targeted tests across 72 files, TypeScript, lint of
  the eight files, 47 Phase C and 12 final approval PostgreSQL tests passed.
  All three PostgreSQL variants passed the 75-query schema check on disposable
  PG17 with tracked migrations; no PostgreSQL skips. Clusters stopped and removed.
- PLAN-2 alone passed `next typegen` plus TypeScript and an offline default
  `next build` (Turbopack, 140/140 static pages) with local font mocks and
  existing generated files. This was not the full Docker build or a live test.
  The alternative `--webpack` build rejected the optional route context on
  `accounts/[id]`; the same generated validators also failed on baseline source,
  so this is not a new PLAN-2 blocker for the default build.
- Independent Muse Ember 1.1 reviews included a non-author adversary and a separate
  verifier. The verifier supported isolating PLAN-2 and all three holds after
  reviewing the split-header counterexample. The lead compared all tracked `src`
  paths with `87a612b` and verified the eight-file delta including two new files.

V3 local rehearsal (29 December 2026 UTC):
30/30 setup checks passed on fresh disposable PostgreSQL 17.12. After revalidation,
all 14 tracked migrations applied and status was up to date. The
[grant suite](../../src/lib/source-statements/grants.postgres.ts) passed 15/15
with no skips, including 12 rollback cases. Deliberate skip-path tests were
negative controls. The real runner returned `synced grants` with both roles present.

Temporary read-only checks after sync, before drift and after recovery, each
covered two logins and 106 public relations including one sequence. **Zero
mismatches** across 11,702 comparisons per pass (1,680 table including 210
`MAINTAIN`, 10,016 column, 6 sequence), plus 36 function checks and seven source
triggers. Checked grant options, membership, ownership, settings, PUBLIC/default
access and source routine search paths. Verified purge permissions without invoking
purge. No import ran. Roles removed; clean shutdown and disposal verified.
Separate Muse Ember 1.1 verifier and adversary passed static review of the
temporary tooling and sanitized results. This shows convergence on direct PG17
connections only, not PG16, pooling, live access, recovery or release readiness.

The 29 December 2026 roadmap review used four disjoint `openrouter/meta/muse-ember-1.1`
review agents, a non-author adversary and a separate verifier. It compared local
history, implementation paths, test assertions, public runbooks and dated handovers,
and confirmed that `0647464` is an ancestor of `87a612b`. It was static inspection
only: no application or PostgreSQL suite, production probe, database check or live
flag read was rerun here. The review's approval covered living-document updates only;
the corrections and approved direction in this file do not claim runtime verification.

R2-v1 implementation verification (29 December 2026, local working tree only):
targeted Vitest suites passed (231 tests across `service-close.test.ts`,
`movements.test.ts`, `movement-proposal-review.test.tsx`, `finance.test.ts` and
`finance-catalog-contract.test.ts`); targeted ESLint passed; `tsc --noEmit` passed.
Independent Muse Ember 1.1 backend and frontend reviewers returned PASS. No
PostgreSQL suite, production probe, deployment, commit or live check was run.

CSV currency-symbol fix verification (29 December 2026, local working tree only):
targeted Vitest suites passed (199 tests across `extraction.test.ts`,
`csv-processor.test.ts`, `manifest.test.ts`, `capture.test.ts` and `evaluate.test.ts`);
targeted ESLint passed; `tsc --noEmit` passed. One Muse Ember 1.1 verifier returned
PASS; the adversarial reviewer flagged one missing memo-symbol test, which was added
before rerunning. New synthetic fixtures are untracked working-tree files until
commit. No schema, flag, production, deployment or commit change was made.

Bounded scoped-read verification (29 December 2026, local working tree only):
targeted Vitest suites passed (175 tests across `read-scoped-checks.test.ts`,
`source-check-summary.test.tsx`, `review-coverage-card.test.tsx`,
`reconciliation-section.test.tsx`, `source-checks/route.test.ts`, `capture.test.ts`
and `evaluate.test.ts`); targeted ESLint passed; `tsc --noEmit` passed. After
OpenRouter credits were restored, a Muse Ember 1.1 adversary and a separate verifier
each returned PASS, confirming no truncated result reaches evaluation and REST/MCP
shapes are unchanged. No schema, flag, production, deployment or commit change was
made.

R2-v2 prerequisite slice verification (29 December 2026, local working tree only):
targeted Vitest suites passed (281 tests across `route.test.ts`,
`service-close.test.ts`, `finance.test.ts`, `movements.test.ts` and
`finance-catalog-contract.test.ts`); targeted ESLint passed; `tsc --noEmit` passed.
A fresh disposable loopback PostgreSQL 17 cluster (trust auth, loopback only,
database `backoffice_phasec_test`, schema via `pnpm prisma db push`) ran
`pnpm test:phase-c-postgres`: 2 files and 56 tests passed, 0 failures or skips,
including unmatch success/revision bump, stale replay/not-found, finalized
status/snapshot refusal, period-locked refusal and both orders of the atomic
matched-leg edit vs `applyMovementMatch` race; the cluster was stopped and its temp
directory removed immediately. A Muse Ember 1.1 verifier returned PASS; after the
PostgreSQL evidence, a separate Muse Ember 1.1 adversary also returned PASS with no
blocking code/test defect. No production access, deployment, staging, commit or push
was made.

Earlier consolidation records include disposable PostgreSQL and browser checks. The
account-blocker session reported a local full-browser timeout, targeted success and
later green CI. No application suite or production probe was rerun for that record
either; its documentation checks remain as recorded below.

The four Phase 0 patch outputs matched the aligned external revisions byte-for-byte
before status annotations. The [project guide](README.md) routes to the resulting
contracts. The earlier review and off-code pilot directions are historical.
The documentation consolidation includes the Git and Docker archive exclusions.
The separate worker guard extension is outside this release.
The shared Docker exclusions passed static path checks; the worker guard rejected
16 inert cases. No image was built or inspected. All 18 archive originals and eight
input snapshots matched their recorded digests, reversing only relative-link changes
for four files. The independent onboarding check answered all eight questions using
the living documents and repository guidance without historical handovers.

At closeout replace outdated claims, record what was actually checked and name the next
authorized action. Keep detailed release history in the owning runbook.
