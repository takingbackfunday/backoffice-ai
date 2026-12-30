# SDD: Bank-to-books — H2b (reproducible accountant handoff)

**Design approved 30 December 2026 (H2b-1 to H2b-4) · proposal only — migration
requires separate review before applying.** Based on [PRD §7](prd-bank-to-books.md),
[H2a](sdd-bank-to-books-h2a.md), [decision register](../bank-to-books/DECISIONS.md#product-and-accounting)
and [interim statements](../specs/sdd-interim-financial-statements.md). Current
reader: [finance-report](../../src/lib/mcp/finance-report.ts),
[accountant-export route](../../src/app/api/finance/accountant-export/route.ts),
[statement service](../../src/lib/financial-statements/service.ts). This document
authorizes no code, schema, commit or deploy.

## 1. Scope and approved decisions

Today previews and downloads rebuild the workbook from live data
(`EXPORT_WARNINGS`: may differ between requests). H2b adds owner-saved,
immutable, downloadable versions. It does not add tie-out, diff view, sharing,
a new MCP tool, or a new page/nav entry.

| # | Decision (30 Dec 2026) | Encoded as |
|---|---|---|
| H2b-1 RD-2 gate | Statement immutability first | §2.1, before any save surface |
| H2b-2 Storage | Sanitized JSON **and** exact XLSX bytes; derived evidence index only | §3, §5 |
| H2b-3 Tie-out | Deferred to v2; explicit non-statement warning ships in v1 | §5 |
| H2b-4 UX/lifecycle | Saved versions list at existing export entry point; preview-hash-bound save; `v1, v2, …` per scope fingerprint; immutable, download-only, app-only | §4 |

Out of scope v1: workbook↔classified-statement tie-out, version diff, delete/
edit of a saved version (erasure-only), ZIP/receipt files, MCP read of saved
versions, external sharing, editing statement sets while `ISSUED`.

## 2. Prerequisites (land and verify before the save surface)

### 2.1 Statement immutability gate (RD-2)

In [statement service](../../src/lib/financial-statements/service.ts)
`deleteSet` / `updateSet` / `saveVarianceNotes`:

- `deleteSet(userId, setId, { force: true })` must refuse `409` when the set
  has any issued snapshot (`FinancialStatementSnapshot.isDraft = false`):
  today `force` deletes snapshots then the set. Draft-only sets keep today's
  forced-delete behaviour. Removing an issued snapshot is erasure-only
  (separate operator path), never an app delete.
- `updateSet` (today writes `status: 'DRAFT'` unconditionally) and
  `saveVarianceNotes` (same) must refuse `409` on an `ISSUED` set, leaving
  status and snapshots untouched. No silent `ISSUED -> DRAFT` demotion. An
  explicit return-to-draft flow, if ever wanted, is a separate decision —
  not smuggled into these two functions.
- Scope is financial-statement sets only; Tax Close deletion is unchanged here.

### 2.2 Builder hardening in `finance-report.ts`

1. **Early 50k check.** Keep the 10,000-parent `take + 1` refusal. Before
   `rows.flatMap(...)` expansion, count projected export rows from the
   already-fetched splits using the same scope predicate (split count per
   fully/partially included parent, `1` when unsplit) without constructing
   `ExportRow`s; refuse `413` (`Export exceeds 50,000 rows…`) before expansion.
   Keep a post-expansion assertion as defence in depth. Update the existing
   overflow test, which currently expands 50,001 splits before refusing.
2. **Numeric money cells.** `Transactions.Signed amount` and
   `Summary` inflow/outflow/net are text cells today; money cells in pivots
   are already numeric. Emit these via the existing numeric-cell helper
   (`toDisplay(money(value))`, `t: 'n'`) so accountants can sum them. JSON
   payload amounts stay two-decimal strings (`toFixed(2)`) — only XLSX cell
   types change. Counts stay numeric; no formula cells.
3. **Pinned `builderVersion`.** Add a module constant (e.g.
   `FINANCE_EXPORT_BUILDER_VERSION = '1'`), bumped on any workbook/payload
   shape change when hardening ships. Record it in payload metadata, a
   `Coverage` row, the preview hash input (§4), and each saved row. Saved
   downloads never rebuild, so an old `builderVersion` workbook stays exact.

Also add the §5 non-statement warning to `warnings` at build time.

## 3. Proposed storage — proposal only

> **Proposal only. Migration requires separate review before applying**
> ([migration ownership](../migrations.md)); do not edit
> `prisma/schema.prisma` from this SDD. No `updatedAt` (immutable rows are
> never updated), no `isDraft` (a saved row is final at insert).

```prisma
model FinanceExportSnapshot {
  id               String   @id @default(cuid())
  userId           String
  scopeFingerprint String   // sha256, §4 — dates + accounts + project + businessOnly
  revision         Int      // 1, 2, … per (userId, scopeFingerprint)
  label            String?  // owner free text; outside fingerprint/previewHash
  builderVersion   String
  scope            Json      // canonical FinanceExportScope (§4)
  previewHash      String   // sha256 hex, §4
  workbookHash     String   // sha256 hex of exact workbook bytes
  workbook         Bytes
  workbookSizeBytes Int
  payload          Json      // sanitized dataset, below — never owner-only fields
  rowCount         Int
  createdAt        DateTime @default(now())

  @@unique([userId, scopeFingerprint, revision])
  @@index([userId, createdAt]) // Saved versions list, newest first
}
```

`payload` shape (all derived from the one sanitized dataset the workbook is
built from; no re-query at save or download):

```json
{
  "kind": "finance-export-snapshot",
  "builderVersion": "<pinned>",
  "scope": { }, "scopeFingerprint": "<hex>",
  "generatedAt": "<save-time build>", "rowCount": 0,
  "rows": [ ], "currencies": [ ], "categoryTotals": [ ], "pivots": [ ],
  "coverage": [ ], "warnings": [ ], "exceptions": [ ],
  "evidenceIndex": [{ "lineId": "", "transactionId": "", "splitId": null, "receiptCount": null }]
}
```

- `evidenceIndex` is derived only from existing export rows
  (`lineId`, `transactionId`, `splitId`, already-withheld `receiptCount`).
  No extra receipt fetches, IDs, links or content at save or read time.
- Strip before persistence (and from the workbook): owner-only
  `unresolvedByCurrency`; live-only `downloadPath` / `appUrl`. Partial-split
  parent fields stay `null` exactly as the builder emits them — never
  backfilled from the parent row.
- **Size guard:** refuse to persist (`413`, no partial row, never truncate)
  when serialized `payload` or `workbook` exceeds byte caps fixed at migration
  review from a measured max-size (50k-row) fixture. The 10k-parent and
  early-50k-row builder caps are the primary bounds; storage caps are a
  backstop. Check `workbook.byteLength` before insert; store it as
  `workbookSizeBytes`.

## 4. API contract (proposed routes)

Auth follows the existing export route: Clerk session, finance-read gate,
`userId` from auth only (never body/query), foreign/absent IDs `404`.
Scope parsing reuses `parseFinanceExportScope` (canonicalizes the deprecated
project alias; rejects incompatible `businessOnly` combinations).

**Canonical scope & fingerprint.** `scope` = `{dateFrom, dateTo, accountIds,
projectId?, businessOnly?}` after that parse. Fingerprint input encodes the
project distinction explicitly — omitted = all lines, `null` = unassigned
only, string = that project — plus sorted account IDs, ISO dates and
normalized `businessOnly: false` when omitted:

```text
scopeFingerprint = sha256(canonicalJson({
  dateFrom, dateTo, accountIds: sorted(accountIds),
  project: {kind:"all"} | {kind:"unassigned"} | {kind:"project", id},
  businessOnly }))                      // hex
```

**Preview hash.** Over the sanitized dataset only (excludes `generatedAt`,
`downloadPath`, `appUrl`, `unresolvedByCurrency`, `label`):

```text
previewHash = sha256(canonicalJson({ builderVersion, scopeFingerprint,
  scope, rows, currencies, categoryTotals, pivots, coverage, warnings,
  exceptions, evidenceIndex }))          // hex
```

So identical books preview identically regardless of preview second; any
included-line change (amount, category, project, split) changes the hash.
The owner preview response may still carry `unresolvedByCurrency` (owner-only,
H2a); it is excluded from the hash and from everything persisted.

| Route | Contract |
|---|---|
| `POST /api/finance/accountant-export/preview` | Body: scope. Builds dataset once (no write). Returns preview projection + `unresolvedByCurrency?`, `builderVersion`, `scopeFingerprint`, `previewHash`, next revision for that fingerprint. |
| `POST /api/finance/accountant-export` (save) | Body: `{scope, expectedPreviewHash, label?}`. Rebuilds dataset in a transaction, recomputes `previewHash`; mismatch → `409`, no write ("books changed since preview — refresh"). Match → build workbook, allocate `revision = max+1` per `(userId, scopeFingerprint)` in the same transaction (unique constraint is backstop; retry allocation on conflict), insert payload+bytes. `label`: trimmed, ≤120 chars, empty→`null`; stored outside hash/fingerprint. Returns metadata (`id`, `revision`, `v<n>`, auto-label, `workbookHash`, `createdAt`). |
| `GET /api/finance/accountant-export/saved` | Metadata list for the owner, newest first: `id`, `revision`, auto-label (`<dateFrom> → <dateTo> · v<n>`, derived — not stored, not hashed), `label`, scope summary, `rowCount`, `builderVersion`, `workbookHash`, `createdAt`. No rows, payload bytes or workbook bytes. |
| `GET /api/finance/accountant-export/saved/[id]` | Lookup by `id + userId` (`404` foreign). Verify `sha256(workbook) === workbookHash`, else fail closed (`500`, never rebuild). Return the **exact stored bytes**: XLSX content type, `Content-Disposition: attachment; filename="backoffice-accountant-<from>-to-<to>-v<revision>.xlsx"`, `Content-Length`, `Cache-Control: private, no-store`, `nosniff`. |

v1 lifecycle: corrections are new saves → new revision, never overwrite.
No `PATCH`/`DELETE` route and no delete button (erasure-only). No diff view.
No new MCP tool; existing live preview/download (`preview_finance_export`,
live `GET` route) is unchanged and still warns it recomputes — only a saved
`[id]` download is reproducible. The Saved versions list extends the existing
accountant-export entry point beside its preview/download controls; no new
top-level page in v1.

## 5. Privacy and accounting invariants

- **H-1 preserved:** fully included split parent evidence counted once;
  partial-scope parent fields (description, bill/payment/suggestion flags,
  receipt count) withheld as `null` in payload, workbook and evidence index;
  excluded sibling amount/total/memo/count not reconstructable from any
  saved artifact, list metadata or filename.
- **H-2 preserved:** `businessOnly` role logic (owned `STANDARD` incl.
  archived + `SHARED_OVERHEAD`; personal/null/unattributed unresolved) and
  restricted coverage ("selected lines only", no account-wide `lastImportAt`)
  flow through the same sanitized dataset. `unresolvedByCurrency` is stripped
  before persistence — it appears only in the authenticated owner preview.
- **No live fallback:** download/list read stored `payload`/`workbook`/`scope`
  only. Later renames, role changes, edits or deletions never alter or
  "complete" an old version; a legacy snapshot missing evidence says so.
- **Non-statement warning (tie-out deferred):** every saved workbook
  (`Coverage` warnings), payload and Saved-list UI carries: workbook totals
  are unclassified workbook totals, **not classified financial-statement
  figures**, and the export is not a reconciliation to bank statements or a
  statement tie-out (v2). Existing live warnings (coverage not verified;
  transfers identified by category label only, not bank-matched) remain.
- Never email/share the file; owner downloads and distributes it. Logs carry
  no payload, descriptions or workbook bytes (existing route precedent).

## 6. Verification plan

| Layer | Cases |
|---|---|
| Unit — builder | Early 50k refusal before expansion (message/status, no workbook); numeric `t:'n'` Transactions + Summary money cells round-trip to exact decimals, pivots unchanged, still zero formula cells; `builderVersion` pinned and bumps with shape; warnings include non-statement line. |
| Unit — hashing/scope | Fingerprint insensitive to account order + alias spelling, sensitive only to omitted-vs-`null` project, dates, accounts, `businessOnly` (never builder version, so a builder bump does not reset the revision sequence). `previewHash` stable across rebuild seconds, changes on any included-line mutation or builder-version bump, unchanged by `label`/`generatedAt`/excluded-sibling mutation. |
| Disposable PostgreSQL | New suite on the `vitest.*-postgres` pattern (disposable DB only, tracked migration rehearsed there): concurrent saves get distinct revisions, unique backstop holds; download bytes byte-identical after ledger edits/deletes; hash-mismatch fails closed; size guard `413` writes nothing; foreign `id`/`userId` `404`. RD-2 gate: `force`+issued `409`, draft-only `force` still works, `updateSet`/`saveVarianceNotes` on `ISSUED` `409` with status/snapshots unchanged. |
| Browser | Component tests for the Saved versions list at the export entry point: `v1`/`v2` labels, free-text label shown, download links, no delete/edit affordance, stale-save `409` prompts refresh; unavailable/empty states state limits. |
| Privacy/withholding | Drive the H2a adversarial case (£70 business / £30 personal split, both orders, single-project scope) through preview→save→list→download: changing only the excluded amount/parent total/memo leaves sanitized payload + workbook cells identical apart from `Generated at`; assert no excluded amount, parent total, memo, receipt count, hidden-sibling ordinal, `unresolvedByCurrency`, link or formula anywhere in stored payload/workbook/list response. |

Run targeted Vitest + the new disposable-Postgres suite; update
`docs/finance-mcp.md` only if live-export cell types/warnings change its
contract. Schema/migration, flag and rollout decisions remain separate
reviews — this SDD settles design, not permission to apply it.
