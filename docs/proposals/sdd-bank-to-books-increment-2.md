# SDD: Bank-to-books — Increment 2 (Automatic bank check)

**Implemented F1–F4 · 28 December 2026 · Original design baseline `23acbdb`**
**Based on:** [PRD](prd-bank-to-books.md) · [Increment 1 SDD](sdd-bank-to-books.md)

> **CSV evidence contract.** §3 is the pre-build baseline; §§8–11 retain slice acceptance and historical rollout criteria. See [current status](../bank-to-books/STATUS.md) for evidence and [role safeguards](../source-statement-roles.md) for operational gates. No change is authorised here.
> The PRD §9 walkthrough is skipped by owner decision. **No time-saving claim is made.**

**Boundary amendment · 29 Dec 2026.** The [bank connections SDD](sdd-bank-connections-actual-port.md)
owns feed I1–I2 under [PRD §5](prd-bank-to-books.md). The historical F1–F4
scope below remains CSV-only. No provider permission follows from CSV rollout.

## 1. Decision and scope

Build an automatic, read-only bank check for file imports.
The owner does not confirm a pass or create a Tax Close.

```text
Import a statement file
  -> keep the bank's original rows, separate from editable transactions
  -> compare this statement with the live ledger
  -> pass:        show the basis; owner does nothing
   -> difference:  identify rows or unmatched counts; link to existing screens
  -> insufficient evidence: explain the limit; never claim a pass
```

**Recommended first scope:** check one server-parsed CSV at a time within
the existing import flow. Match the submitted data, not the authenticity or
completeness of the bank's export. Keep Excel, PDF, mixed-format requests
and legacy clients on today's import path without a pass or source snapshot;
explain the limit once in the result when enabled. No re-upload task.
Support multiple CSVs as independent checks in one atomic import.

**Out of scope:** new screens or routes; bank connections or feeds; fuzzy
matching; union of many overlapping statements; saved views; H/S work;
MCP/export exposure; any write to Tax Close or coverage status.

**Feature flag:** `SOURCE_STATEMENT_CHECK_ENABLED`, default off.
Off stops capture and check surfaces, not retention, deletion blockers or approved purge.
Coverage classification is unchanged. On + missing evidence = `Basis unavailable`.

## 2. Owner outcomes

| Outcome | Meaning | Owner action |
|---|---|---|
| **Pass with basis** | A complete statement matches the live ledger for its stated scope. | None. |
| **Difference** | A known captured row is missing or changed, or complete evidence has extra ledger entries. Name exact rows when known, otherwise show the group and excess count. | Open the scoped entries or fix the stated difference. |
| **Internal balance mismatch** | The statement's own declared balances/totals disagree with its captured rows. | Check the file or mapping. Kept separate from ledger differences. |
| **Basis unavailable** | No usable complete statement, or evidence cannot support a safe comparison while the feature is on. | None required. Names the limit. |
| **Check failed** | The check errored after a successful import. | None. Import is intact; no pass is claimed. Transient, never stored. |

Rules:

- **Net zero never passes with unmatched rows.**
- **"Bank-reconciled" is never used here.** That stays with formal Tax Close verification.
- A pass needs no confirmation click, no mandatory monthly task and no Tax Close.
- Opening or reading a result writes nothing. Every result is fresh and shows its `asOf` time.
- Equal identical rows are matched **by count** (see §6). Two genuine identical
  purchases can pass when both sides contain both. Two versus one is a difference,
  not an ambiguity.
- Flag off hides the source-check note entirely; it does not add "Basis unavailable"
  banners to every import.

### Change for change: before vs after

    KEY
    BEFORE  = what happens today
    AFTER   = what happens with Increment 2
    EFFECT  = EASIER or SAME or SAFETY ONLY

Each change must save the owner work or leave their work unchanged.
Safety work must not add a new owner task.

```text
+-- OWNER FLOW, FLAG ON ------------------------------------------+
|                                                                 |
| BEFORE  upload -> manually compare -> search screens -> guess   |
| AFTER   upload -> automatic check                               |
|                   |-- pass      -> no action                    |
|                   `-- difference -> rows or counts + links      |
|                                                                 |
| EFFECT  EASIER: one manual comparison removed                   |
+-----------------------------------------------------------------+

[1] AUTOMATIC CHECK AFTER UPLOAD
    BEFORE  Owner scans transactions or Tax Close
    AFTER   Result appears after the same upload
            A pass needs no click
    EFFECT  EASIER

[2] EXACT DIFFERENCES AND LINKS
    BEFORE  Owner rebuilds account, month and filters
    AFTER   Links exact rows or the affected group and excess count
    EFFECT  EASIER

[3] INTERNAL STATEMENT MISMATCH
    BEFORE  File totals checked at upload; ledger check separate
    AFTER   Statement-vs-itself error shown before ledger blame
    EFFECT  EASIER

[4] IDENTICAL ROWS
    BEFORE  No check; a naive matcher flags genuine repeats
    AFTER   2 source rows + 2 ledger rows -> PASS
            2 source rows + 1 ledger row  -> one missing
    EFFECT  EASIER: fewer false alarms

[5] LIMITS: PARTIAL / OFF-CYCLE / NO DATES
    BEFORE  Owner guesses what the file proves
    AFTER   Check claims only stated or observed dates
    EFFECT  SAME WORK, TRUER ANSWER

[6] BASIS UNAVAILABLE (FLAG ON)
    BEFORE  No source check exists
    AFTER   States the limit; no required upload just because absent
    EFFECT  SAME: no new task

[7] EXISTING SCREENS ONLY
    BEFORE  Upload / transactions / Review / Tax Close
    AFTER   Same screens and routes, with the check inside
    EFFECT  SAME NAVIGATION

[8] WRONG CSV MAPPING
    BEFORE  No source correction path
    AFTER   Existing preview -> "Replace earlier upload"
            Source evidence replaced; ledger untouched
    EFFECT  EASIER RECOVERY, only when wrong

[9] DELETE IMPORTED TRANSACTION
    BEFORE  Delete allowed under today's rules
    AFTER   Still allowed; retained bank row shows as difference
    EFFECT  SAME ACTION, VISIBLE RESULT

[10] REPEAT THE SAME FILE
    BEFORE  Duplicate logic adds 0 transactions
    AFTER   Still adds 0 transactions; delivery checked separately
    EFFECT  SAME

[11] PASS CONFIRMATION / MONTHLY TASK
    BEFORE  No automatic pass exists
    AFTER   No confirmation, no task, no Tax Close created
    EFFECT  SAME: no added work

[12] REVIEW COVERAGE / TAX CLOSE NOTE
    BEFORE  One formal status
    AFTER   Separate read-only check beside it; formal stays primary
    EFFECT  EASIER TO UNDERSTAND, same close rules

[13] FEATURE FLAG OFF
    BEFORE  Today's product
    AFTER   Identical: no new notes, writes or prompts
    EFFECT  SAME

[14] LOCKED MONTH / ARCHIVED ACCOUNT
    BEFORE  Locked rows skipped; archived import refused
    AFTER   Same rules; check explains limit; history readable
    EFFECT  SAME

[15] ORIGINAL BANK TEXT
    BEFORE  Editing a transaction loses its only description
    AFTER   Original bank row kept for comparison
    EFFECT  EASIER INVESTIGATION

[16] FRESH CHECK AFTER EDITS
    BEFORE  Manual comparison can be out of date
    AFTER   Live ledger data on every read; shows as-of time
    EFFECT  EASIER, no stale pass

[17] SOURCE TABLES AND SQL GUARD
    BEFORE  No source evidence stored
    AFTER   Two additive tables later; facts cannot be silently changed
    EFFECT  SAME FOR OWNER, protects evidence

[18] ATOMIC CAPTURE AT IMPORT
    BEFORE  Flag off keeps today's import
    AFTER   Flag on saves ledger and source together
            Rare write error rolls back whole import
    EFFECT  SAME NORMALLY, no half-import to repair

[19] REPLACEMENT CHAIN AND ERASURE
    BEFORE  No source correction path
    AFTER   Wrong capture replaced, never edited
            Proposed owner erasure purges source evidence
    EFFECT  SAME, correction only when needed

[20] FEEDS / NEW EXPORTS / NEW SCREENS
    BEFORE  Existing import and reporting surfaces
    AFTER   Deferred out of this increment
    EFFECT  SAME, fewer new things to learn

    NOTE
    An excluded import row or a deleted transaction can show a
    visible difference. That is a real bank-vs-ledger exception,
    not an extra confirmation prompt.
```

## 3. Pre-implementation baseline (`23acbdb`)

| Area | Current behaviour |
|---|---|
| Duplicate detection | `src/lib/dedup.ts`: account + date + signed amount + lower-cased description hash, plus occurrence for genuine repeats. Original hashes survive edits. |
| Import commit | `src/app/api/transactions/import/route.ts:119-235`: period gate, account row lock (`requireActiveAccount`), duplicate reconcile, overlap choice, `createMany(skipDuplicates)`. A zero-insert file deletes or never creates `ImportBatch`. |
| Statement header | `ImportStatementHeader`: optional declared dates/balances/totals from explicit preface labels, stored only under `STATEMENT_INTERVAL_COVERAGE_ENABLED`. |
| Files and currency | `Transaction` has no currency; account currency is used. CSV preamble parsing has no currency field. A declared file currency conflict cannot currently be detected. |
| Tax Close lines | `StatementLine` is editable and close-scoped. Uploads never create them. Formal reconcile persists `StatementPeriod.status`; Slice D preview is read-only. |
| Existing surfaces | Upload completion Dialog; account/date-scoped transactions from Slice D; Monthly Review coverage card; Tax Close read-only period preview. `safeReturnTo` validates return links. |
| Deletes and locks | `deleteOwnedTransactions` blocks linked bills/payments/Tax Close records, not ordinary imports. Locked dates are skipped at import and reported. |

`reconcilePeriod()` (`src/lib/tax-close/reconcile.ts`) is correct for Tax Close,
but its first-match (`:134-143`) picks an arbitrary identical entry, an invalid
explicit link is silently skipped (`:126-131`), and timing items bind/subtract
without bidirectional proof (`:157-177`). **Automatic checking uses its own pure
multiset evaluator. `reconcilePeriod()` and formal Tax Close are not changed.**

## 4. Source evidence (additive migration)

Two new tables, separate from ledger transactions and Tax Close lines.

### 4.1 `SourceStatementBatch` — one uploaded statement delivery

| Field | Meaning |
|---|---|
| `id`, `accountId` | Owner derived from the restricted account relation, not a second editable owner stamp. Unique `(accountId, id)` for same-account references. |
| `deliveryId`, `fileIndex`, `requestDigest`, `fileCount` | Unique `(accountId, deliveryId, fileIndex)`. One delivery per confirmed multi-file request. Persist enough per-file results to return the original counts on retry. |
| `importBatchId` | Nullable provenance ID, checked against this account on insert; no cascade. Omit filename and raw file. |
| `parserVersion`, `inputCount`, `basis`, `evidenceDigest` | Verified preview facts and scope. Digest is for grouping equivalent evidence, never a delivery key. |
| `declaredPeriodStart`, `declaredPeriodEnd` | Only from explicit statement dates; never inferred. |
| Declared opening/closing/credits/debits + presence flags | Kept side-aware; absent is not zero. |
| `currency`, `currencyBasis` | Account currency with basis `account`. The UI says this is an assumption. |
| `completeness` | `complete` only for verified extraction with all records accounted for and only `inserted`, `matched_existing` or correction-only `source_only` outcomes. Complete evidence can still show differences. |
| Outcome counts | Inserted, matched (including repeats), source-only, excluded, locked, unreadable, rejected, ambiguous. Unknown counts are null, never zero. |
| `supersedesBatchId`, `reasonCode` | Optional unique predecessor with same-account composite FK; reason from a closed list. Immutable at insertion. Derive successor, never write both directions. |
| `createdAt` | Delivery time. |

A statement with an excluded, locked, unreadable, rejected or unresolved row is
**incomplete**. It never yields a pass. We do not invent a declared currency.
The separate feed path checks account currency at link and commit, rejects row
currency conflicts before matching and never captures CSV evidence.

### 4.2 `SourceStatementLine` — one original bank row

| Field | Meaning |
|---|---|
| `id`, `batchId`, `sourceOrdinal` | Restricted batch relation; inherit account and owner. Unique `(batchId, sourceOrdinal)` within the input, not a physical line number. |
| `date` (`YYYY-MM-DD`), `amount` (signed), `currency` | Original bank facts. Refunds stay signed separate rows. |
| `descriptionOriginal` | Parsed bank description only; no arbitrary `rawData`, notes or extra columns. Untrusted display text. |
| `bankHash`, `occurrence` | Original account-scoped duplicate key and input occurrence for later evidence checks, not the allocated storage slot. Include in owner purge. |
| `transactionId` (nullable) | Plain ID with uniqueness per batch when non-null. Check same-account existence at insert and scope every lookup through the account. No FK blocking transaction deletion. |
| `outcome`, `reasonCode` | `inserted`, `matched_existing`, `source_only`, `excluded_owner` (including declined overlap), `ambiguous_pending`. Repeat delivery is not a separate row outcome. |
| `createdAt` | Capture time. |

Locked, unreadable and rejected rows are **not written** into the account;
their counts live on the batch. Other parsed rows are retained even when the owner
excluded them, so the check can name the exact missing row.

**Every intentional delivery is separate.** Repeating a complete file against
unchanged entries adds zero ledger rows and records a distinct delivery.
Transport retries return the same delivery. Deliveries are never summed.
No union of overlapping statements is created. No backfill is invented from old
transactions. Normal import can still add genuinely missing rows after preview;
source-only replacement cannot.

**Feed identity belongs to the [Port](sdd-bank-connections-actual-port.md).**
It has separate identity, fetch and receipt records. A feed never creates a
file batch, CSV manifest, source delivery, statement header or check. Its
committed entries remain ordinary ledger rows for a later genuine CSV comparison.
CSV purge has no authority over provider history or vice versa.

**Reverse overlap (Port package 2C):** a separately gated change to file
preview and commit must resolve ambiguous feed-backed matches before posting.
It cannot weaken §5’s manifest, counts, locks or retry checks. Matching a
provider alias alone never proves a statement line or a pass. A reviewed
match can prevent a duplicate while the CSV comparison still shows a difference.

## 5. Capture at import commit (Slice F2)

**Implemented boundary:** the [signed preview](../../src/lib/source-statements/manifest.ts) caps the request at 50 files, 8 MiB and 50,000 physical lines, with a 30-minute expiry. Refresh a stale preview; do not fall back to an unsigned capture. The [import route](../../src/app/api/transactions/import/route.ts) requires a manifest and CSV source for every file in a capture request. Submit attended-worker artifacts separately. A capture failure rolls back the ledger write; an evaluator failure after commit does not.

### Preview and retry boundary

`/api/upload` currently accepts CSV text even for client-converted files.
Send source kind per file independently of header availability. For eligible
CSV previews return a short-lived server-authenticated manifest binding owner,
account, review scope, currency, delivery ID, ordered file indexes, mapping,
parser version, declared facts with presence flags, input/skipped counts and
ordered source-row digest (including ordinals and original descriptions).
Compute facts independently of `STATEMENT_INTERVAL_COVERAGE_ENABLED`.
Never sign client assertions about counts. This proves what the server parsed,
not the original medium. Unknown or lossy parsing, unsupported precision,
ambiguous preambles or skipped structural records preclude a pass. Surface
CSV tokenizer errors even if `skippedCount` is zero (e.g. an unclosed quote
merges records). Preserve nullable declared sides before legacy zero-filling
and closing-only values before date gating. Bind delimiter, resolved date
format and header position. Bound bytes and record counts before parsing.

At commit verify the manifest and complete ordered row set, including skipped
rows; bind only source facts, not owner edits such as project assignments.
Missing legacy manifest means ordinary import only. Invalid, expired or altered
new submissions require a fresh preview, not silent fallback. Reject known
currency conflicts; disclose account-currency assumption when not declared.
Keep keys, manifests and raw text out of logs. No preview writes.

Under the existing period gate then account lock, recheck scope and currency.
Look up the whole delivery **before** changing history. Same ID and identical
canonical request (including owner choices, correction target and file order)
returns committed counts/IDs and a fresh check without repeating profile
updates, review attachment or jobs. Partial reuse or a different digest is
a conflict. A new preview gets a fresh ID; a network retry reuses the old one.
After expiry require a fresh preview, never silently mint a replacement retry.

### One transaction, including zero inserts

1. Preserve `dedup.ts` exactly: hashes, occurrence memory, preview duplicate/overlap,
   locked split, commit recheck and owner include/skip decision.
2. Each input record has one terminal outcome; counts sum to `inputCount`.
   Link inserted rows by **allocated** hash, not preview occurrence (holes
   are reused). Missing expected inserts roll back. For replays resolve
   distinct existing IDs using original hashes and same-account history,
   including moved rows. Count-based dedup alone is not identity: retain
   unprovable links as ambiguous and incomplete, never guess or insert again.
   Owner exclusions stay unlinked; locked/unreadable/rejected are counts only.
   Never infer exclusion solely from `skip` (also true for locked and duplicate
   rows). Recheck the decision even for skipped rows. Any unexpected
   `createMany` shortfall rolls back instead of inflating duplicate counts.
3. Write batch + lines + counts atomically. If capture fails, the import rolls back
   with a clear error. No background worker or retry queue is added.
4. Matched entries keep categories, splits, notes, receipts and prior corrections.
   Capture never updates an existing transaction. Splits keep the parent link.

5. Finalize each source delivery before both early exits in
   `transactions/import/route.ts:178–181,209–213` (unexpected insert conflicts
   now abort). Return `perFile[].sourceBatchId`. A replay-only file needs
   neither a ledger batch nor an `ImportStatementHeader`. No new ledger rows
   means no new matching jobs, review attachment or `lastImportAt` change.
   The preview button and `use-import-submit.ts:43` currently block zero
   selected rows. Allow **Check existing entries** as the existing submit
   action for verified all-replay files; recheck under lock and reject if
   insertion would now be needed. Never auto-commit a preview. All-locked,
   all-invalid or deliberately deselected files alone need no commit.

Flag off: no source reads/writes or new prompts. Reject in-flight explicit
source-only actions safely if disabled; never reinterpret them as ledger imports.

## 6. Automatic evaluator (pure, read-only) — Slice F3

One pure module takes an owner-scoped account, **one batch**, its lines, and all
live ledger transactions for the account in scope plus linked IDs moved outside
the dates. Read them from one consistent snapshot. No DB writes, no stored verdict.
Splits count once through the parent. Nothing is read from a paginated 200-row page.

### Scope and eligibility

- **Declared interval:** use the batch's statement dates when both exist. A calendar
  month claim requires a complete statement covering the whole month.
- **No declared dates:** use the observed span of captured rows. A pass is allowed
  only with basis text: *"Checked imported rows only; no statement period was
  declared, so coverage is unknown."* It is never a whole-month claim.
- **Partial or off-cycle statement:** speaks only for its own dates, never a month.
- **Complete required for pass.** Hidden ledger-only entries are not called
  differences when the delivery is incomplete, because missing source rows may
  explain them. A captured row with no live ledger match is still a known difference.
- **Internal facts first, only with all contributing rows known.** Never
  compare partial sums after a locked/unreadable row is omitted. If opening
  + captured activity ≠ closing, or declared
  credits/debits disagree with captured signed rows, report `internal balance mismatch`
  before any ledger difference. Absent balances/totals are "not checked", not failed.
- Empty input, one-sided/inverted dates, rows outside declared bounds or
  changed account currency cannot pass. Use calendar dates and exact signed
  decimals; no rounding tolerance or timezone shifts.

### Matching (multiset accounting)

1. Reserve each captured link once. A missing ID is **statement-only**;
   a changed date or signed amount is a linked difference showing both facts,
   even outside the interval. Never consume an unrelated replacement or
   count a changed linked entry twice. Memo, splits and category do not matter.
   If an actual re-import restores the same original hash, show the new
   ID as a possible repair, not as the deleted entry. Only a verified
   replacement delivery can retire the earlier broken link.
2. For unlinked `source_only` facts, allow a later normal import to repair
   the difference only via an unambiguous original bank hash and occurrence
   on an unused live entry, with matching date and amount. Never transfer
   a previously broken explicit ID link by amount. Compare remaining counts
   by `(account, currency, date, signed amount)`. An unresolved correction
   row stays missing even when another entry happens to tie its count.
   For a group with no provable identity, report only the excess count, not
   an invented pairing. A count tie cannot clear an unresolved identity.
   Excess ledger entries are **ledger-only** only with complete evidence.
3. Two identical purchases linked to two distinct live entries pass by count
   without sorting by memo. Refunds and purchases are separate signed groups.
4. Manual or legacy entries are normal ledger entries. There is no fabricated
   source evidence and no assumption that every ledger row came from a file.
5. Automatic checking does not consume Tax Close timing items. Those stay in the
   formal period preview, under their own close. A net difference is shown for
   information only and never decides pass/fail.

The result includes the batch, scope, basis, `asOf`, statement-only rows,
ledger-only entries, changed links, matched counts and any internal discrepancy.
No verdict cache. Report known differences alongside higher-priority issues.

### Outcome order

```text
internal statement facts disagree                  -> internal balance mismatch
missing/changed link or known excess source count -> difference (even if incomplete)
incomplete/invalid basis, no known difference      -> basis unavailable
complete delivery, excess ledger entries           -> difference
complete delivery, equal counts, facts tie         -> pass with basis
```

## 7. Corrections, deletes, flags and retention

### Corrections (Slice F4)

Choose **Replace earlier upload** in preview for a single corrected CSV.
Show both scopes, counts and reason; label **0 ledger changes**. This is a
distinct source-only branch before any ledger writes, not normal import with
`skip` set. Require same owner/account, active predecessor, equal scope and
basis, complete parse, no locked rows, unresolved identities or internal
mismatch. A provably absent entry is `source_only`, a valid captured fact
for this branch only; it must show as missing. Ledger repairs use normal
flows. Changed scope requires separate review; overlap alone is insufficient.

Lock and recheck the predecessor under the account lock. Only allow a new
row to point to an existing predecessor, never itself; enforce unique successor,
immutable links and no cycles at DB level (including multi-row inserts).
A losing request gets stale conflict; failure leaves the old batch active.
Exclude superseded evidence, never alter the original transactions.

**Return visits:** show active deliveries intersecting the selected scope,
labelled with their full dates and basis. Recompute each for its own scope.
Show exceptions first; collapse only equivalent evidence with the same links,
outcomes and result. A later partial file never hides a difference. No
combined pass. Never display a check outside the owned account/date context.
For a narrow date filter, link to full statement scope before showing
out-of-range details. If a full read fails, show unavailable/failed, retry
on next visit and never reuse stale results.

### Transaction deletion

Deleting a source-linked transaction is **allowed**, not blocked. The source line
stays and the next automatic check shows a **statement-only difference**. This is
the required "compare later edits and deletions against the source" behaviour
(Increment 1 SDD line 51). Normal account hard-delete remains restricted when source
records exist. Include replay-only evidence in `accountBlockers` and map a
concurrent FK rejection to the same explanation, even after disabling capture.

### Locks and archived accounts

Locked rows get no source line; their batch is incomplete and explains the locked
count. Archived accounts reject new imports; their history remains readable.

### Security and retention

- Every load and correction is scoped by `userId` and owned account. Foreign IDs
  behave as not-found; scope never widens.
- Memo text is untrusted text: escaped rendering, control characters stripped, never
  logged or put in job payloads/analytics. Logs carry IDs, counts and reason codes only.
- No new MCP or accountant-workbook exposure in Increment 2. Source-only memo text
  stays in the authenticated owner UI. Later export needs its own scope review.
- [Implemented policy](../../src/lib/source-statements/policy.ts): **“Deleting a transaction keeps the uploaded
  evidence for comparison. Approved owner erasure removes all automatic-check
  evidence for that owner, including earlier versions.”** No claim about
  other ledger data or backups. Keep parsed facts, not raw files or filenames.
  Archiving an account does not purge evidence. It blocks permanent account deletion
  even with capture disabled; refresh the deletion review on conflict.
  Follow the [owner-wide operator procedure](../source-statement-evidence-purge.md)
  including superseded deliveries, count checks and replay after restore. No self-service purge.
- Register guards in `docs/sql/` and `scripts/apply-sql-guards.mjs`. Block
  app updates and deletes on both tables. Require a separate restricted
  operator path for an atomic owner purge, lines first then complete chains;
  verify zero remaining rows and unaffected other owners. No request-level
  bypass. Rehearse grants and guard behaviour before enabling capture.

## 8. Existing surfaces and slices

These are the original independent delivery boundaries, not pending work. Preserve a safe flag-off state.

| Slice | Scope | Exit check |
|---|---|---|
| **F1 — storage safeguards** | Additive tracked migration, separately installed guards, restricted purge, account blockers, flag helper and docs. No capture. | Disposable migration, guard, isolation and erasure probes pass. No production DB change. |
| **F2 — capture** | Preview/response outcomes + atomic capture at import commit, behind flag. No evaluator surface yet. | Existing import suites pass flag-off; capture tests pass flag-on. |
| **F3 — check + upload result** | Pure multiset evaluator + automatic result in existing upload completion Dialog. Computed after commit outside the import lock. Evaluator failure shows `Check failed`; import stays committed. | Unit matrix + Postgres parity; failure isolation; no new screen. |
| **F4 — return visits + correction** | Scoped account/date transactions summary, Monthly Review source note (no tier change), separate Tax Close read-only source section (formal primary), and explicit Replace earlier upload in preview. | Existing links/tests; foreign scopes fail; supersession chain works. |

Surfaces never say "Bank-reconciled" or "verified" for this check. Copy proposes:
**"Bank check passed"**, **"Bank check found differences"**, **"Bank check unavailable"**,
each with basis and `asOf`. Archived history stays readable without an upload link.
While loading or after a failed refresh, do not show a prior account's result.

## 9. Verification (unit + disposable Postgres)

No production data is used. Every slice runs lint, tests, Postgres suites,
`validate:sql`, capability and naming checks, and build.

| Case | Pass condition |
|---|---|
| A2 overlap | Ledger +€200, complete file adds −€50 with +€200 replay; activity +€150; check passes; repeating adds 0 transactions. |
| A3 false zero | +€500/−€200 against +€800/−€500 shows net 0 and **differences**, never pass. |
| Two identical purchases | 2 source + 2 ledger (−€12.50, same date) passes. 2 source + 1 ledger shows one statement-only difference, not ambiguity. |
| Preserve owner work | Edit and split one imported entry, add notes/category, re-upload overlapping file: transaction untouched, split survives, no new entry. |
| Refund and changed memo | +€63 refund stays distinct from −€63 purchase; changed memo never auto-discards on amount alone. |
| Delete after capture | Allowed; source stays; next check reports the exact statement-only row. |
| Internal mismatch | Declared opening/closing or credits/debits disagree; separate from ledger difference. |
| Partial / off-cycle / no header | Partial and off-cycle claim only own dates; no header uses observed-only basis wording, never a month claim. |
| Incomplete delivery | Excluded, locked, unreadable or rejected row blocks pass; known missing captured row still shown. |
| Legacy re-upload | Old transactions unchanged; real source rows captured for the new delivery; second replay adds 0 transactions. |
| Correction | Explicit replacement removes old batch from checks; old batch retained; cross-owner/account rejected; one-to-one/no cycle. |
| Locks / archived | No source row in locked dates; incomplete basis names count. Archived import fails; history readable. |
| 201+ entries / month end | Full scope, split parent once, month-end date exact, totals independent of page. |
| Concurrent retry | Same delivery twice: one ledger set, one source set, same receipt. Intentional repeat: new source set, no additional entries. |
| Cross-owner / raw SQL | Foreign IDs not found; no leak. Fact update/delete and fork/cycle inserts rejected. New successor and authorized purge work. |
| Structural loss / tampering | Merged CSV records, skipped preamble data, changed header, omitted/reordered row, stale manifest and >2 decimal places cannot pass. Zero credits vs absent credits stay distinct. |
| Retry / occurrence holes | Equal filenames remain distinct. With occurrence 1 surviving, an inserted occurrence 0 links to its actual allocated ID. Lost response repeats no side effects; changed payload conflicts. |
| Flag off / failure | No source writes; no new notes; import unchanged. Forced evaluator error leaves import committed and shows failed check, not pass. |
| Tax Close + MCP | Formal preview/status/coverage byte-identical; overlapping closes untouched; no new memo in MCP/workbook. |

## 10. Rollout, rollback, approvals

These are the original rollout criteria. The [dated cutover record](../bank-to-books/STATUS.md#recorded-rollout)
reports subsequent global enablement. Do not repeat rollout or change a live switch
to match a default. Follow the [current operational gates](../source-statement-roles.md)
only for a separately authorized transition.

- Rehearse the tracked migration on a **disposable Postgres** database. Apply to
  production only after explicit owner approval; Fly does not run migrations.
  Keep migration deploy and code deploy separate.
- Flag default off. No owner rollout before F4. Turning it off hides checks
  and stops new capture; storage protections and approved erasure remain.
- Code slices revert independently. Additive tables remain inert; never drop them as
  part of an app deploy.
- No worker deployment, production database change, flag enable or production
  mutation is part of this proposal.

**Historical approvals:** F1 covered the source model and erasure wording. F4 covered
the existing-screen copy and explicit Replace earlier upload action. They confer no new authority.

## 11. Design review — 28 December 2026 (acceptance gates, not approval)

**Historical F1 hold, superseded by implementation.** Keep the exception-only UX.
The cases below remain regression criteria, not test results or outstanding owner questions.

| Decision | Proposed acceptance case |
|---|---|
| **What proves completeness?** | A CSV has 10 data rows; one fails parsing and nine reach commit. Even if those nine match, no pass. Bind server-verified row outcomes, counts, header and scope to the submitted file and mapping; missing or inconsistent evidence cannot pass. Distinguish an unknown extraction count from zero. For PDF/OCR or sheet conversion without reliable coverage, show the limitation without a task. Start pass eligibility with verifiable CSV inputs. |
| **What does a match prove?** | Delete linked purchase A and add unrelated B for the same −€12.50 on the same day. Equal counts must not conceal the broken link. Show A as missing and B as extra for complete evidence. A memo/category edit on the same live ID still passes. Two genuinely identical live purchases still pass by count; never reuse one entry twice. If identity is unknowable, show the group and count rather than guessing an exact row. |
| **Which records survive erasure?** | Verify the chosen owner-wide purge (§7), including superseded uploads. Test the operator path, account deletion blockers, guard exceptions and post-erasure visibility for all facts, identifiers, dates, amounts and counts. Text redaction alone does not establish erasure. |
| **Who owns each link?** | Derive owner through account or enforce consistent composite keys. Reject cross-account/owner batch, line and replacement links in raw SQL; verify nullable ledger references at capture and on read without blocking later deletion. Install and verify the guard through `db:guards` as well as rehearsing migrations. |
| **Retry or new delivery?** | Retrying the same commit creates one source snapshot; an intentional second upload gets its own snapshot and zero new ledger entries. Define a delivery identity distinct from a file hash. Capture facts on both zero-insert paths with nullable `importBatchId`, including declared balances and dates. |
| **Which evidence is active?** | Two competing replacements of A yield one successor and one stale response. Use one unique predecessor link and derive the inverse. Reject cycles, incomplete replacements and accidental narrowing of coverage. A later partial upload must not silence an older unresolved difference. On return, identify the delivery and dates, collapse equivalent replays, and never combine batches into a month pass. |

**Additional evaluator tests:** a locked row omitted from captured lines must
not manufacture an internal balance mismatch; test totals only against a
known complete set of relevant source facts. Empty input, inverted dates and
rows outside declared bounds cannot pass. An evaluator timeout leaves the
import committed; reopening the existing account view retries automatically.
The initial release required return visits and correction before owner rollout (F4).

**Implementation anchors at `23acbdb`:** `src/app/api/transactions/import/route.ts`
(request schema and early exits at 178–181 and 209–213), `src/lib/csv-processor.ts`
(skipped rows), `use-import-submit.ts` (preview vs submitted fields),
`extract-statement.ts` (discarded OCR rows), `src/lib/accounts.ts`
(`accountBlockers`) and `scripts/apply-sql-guards.mjs` (guard registration).
