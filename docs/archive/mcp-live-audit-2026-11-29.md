# Backoffice MCP — live read-only audit (2026-11-29)

**Scope:** production `https://backoffice.cv/mcp`, authenticated as the existing OpenCode login (`finance:read offline_access`), read-only. No write executed: ten write-path probes were rejected at the auth layer before dispatch, and the account count was unchanged (26).

**Why this exists:** a MECE battery of the checks a signed-in Backoffice user would actually make — "what do I own, what did I spend, what is outstanding, can I trust the totals, what happens when I pass a bad filter, and can an agent write?" — plus the client-integration path.

## Result in one line

**229 scripted assertions: 224 pass, 3 fail (one defect), 1 skip, 1 UX finding.** The server is healthy, tenant-scoped, and numerically consistent. One real filter bug: `search` treats `%` and `_` as SQL `LIKE` wildcards. One client fix was required and is now applied: OpenCode 2.1.4 needs `"protocol": "legacy"` for this server.

## Data snapshot

| Entity | Count / shape |
| --- | --- |
| Projects | 19 (`PROPERTY`, `OTHER`; 0 inactive) |
| Accounts | 26, all `USD` |
| Institutions | 18 (`US`, `PR`, `UK`, `DE`; 9 global) |
| Category groups / categories / payees | 21 / 113 / 342 |
| Import batches (first account) | 7 |
| Transactions, 2024-01-01…2026-11-29 | 1,874 (1,101 in 2025) |
| Invoices / bills / work orders / receipts / jobs / time entries / quotes | 0 / 0 / 0 / 0 / 0 / 0 / 0 |
| Transfer-labelled rows | 57; transfer exclusion changes export totals on 8 accounts |

The authenticated account owns real ledger and property data but **zero obligation and Studio rows**. Empty results for those nine tools are correct, not over-filtering. Positive-path checks for those domains remain unverified (see dimension 4).

## MECE matrix

| # | Dimension | What it isolates | Tests | Result |
| --- | --- | --- | --- | --- |
| 1 | Protocol & transport | Challenge, stateless Streamable HTTP, `ping`, malformed bodies, 4 protocol revisions, method/header hardening | 24 | 24 pass |
| 2 | Catalog & schema | 31 tools, unique names, closed schemas, annotations, no caller `userId`, no raw SQL/HTTP proxy | 13 | 13 pass |
| 3 | AuthZ & tenancy | 10 write tools under read scope; foreign IDs; user-id injection; page past end; denial UX | 25 | 24 pass, 1 finding |
| 4 | Domain reads | Account/project/transaction/category/payee shapes, ordering, empty sets | 32 | 32 pass |
| 5 | Query semantics | Inclusive dates, signed amount bounds, `projectId: null`, `categoryId: null`, currency, pagination boundaries | 22 | 22 pass |
| 6 | Aggregation consistency | `list` = `summarize` = export preview; rule preview counts, partitions, operators, examples | 39 | 39 pass |
| 7 | Validation & errors | Reversed/367-day ranges, impossible dates, bad enums, 51 IDs, unknown keys, foreign filters, no stack/SQL leaks | 29 | 29 pass |
| 8 | Privacy & minimization | No tokens, PII, OCR text, quote cost/margin, bank credentials; narrow shapes | 15 | 15 pass |
| 9 | Reliability | 25 mixed concurrent reads, repeated reads, latency | 8 | 8 pass |
| 10 | Search text semantics | Literal `%`, `_`, quotes, backslash, length cap, notes isolation | 7 | 3 pass, 3 fail, 1 skip |
| 11 | Obligations/Studio filters | Status/date/vendor/project/billable filters on empty sets; 366-day caps | 15 | 15 pass |
| | **Total** | | **229** | **224 pass, 3 fail, 1 skip, 1 finding** |

The dimensions are disjoint by observable contract (transport, catalog, auth, each domain, each query operator, each cross-tool invariant, each failure class, each privacy class), so a pass is attributable to one behavior rather than a lucky combination.

## Defect: `search` is a `LIKE` pattern, not literal text

**Severity:** medium (wrong results, no cross-tenant exposure). **Repro (live, 2025 scope):**

| Call | Rows returned | Rows actually containing the literal |
| --- | --- | --- |
| `list_transactions({dateFrom:"2025-01-01", dateTo:"2025-12-31", search:"%"})` | 1,101 of 1,101 | 0 |
| `list_transactions({..., search:"_"})` | 1,101 | 11 |
| `list_transactions({..., search:"Z%le"})` | 100 (limit) | 0 — it matches `Zelle` |

**Root cause:** `src/lib/mcp/finance-data.ts` builds `description: { contains: search, mode: 'insensitive' }`. Prisma passes the value into `ILIKE '%…%'` without escaping `%`, `_`, or `\`.

**Fix:** escape the term before `contains`, or switch to `POSITION(LOWER($1) IN LOWER(description)) > 0`:

```ts
const escaped = search.replace(/[\\%_]/g, c => `\\${c}`)
```

Add regression tests for `%`, `_`, `\`, `Z%le`, and a normal term.

**Why it matters:** an agent asked "find transactions with a 50% fee" will claim every row matches; a user searching an underscore gets the whole ledger. Counts and follow-on summaries are silently inflated.

## Applied integration fix: OpenCode needs `protocol: "legacy"`

`opencode mcp list` on **2.1.4** consistently reported `failed: Request timed out`, even though direct HTTP and the official MCP SDK connect in <1 s (initialize 165–262 ms, `tools/list` 416 ms). The server answers OpenCode's 2026-07-28 `server/discover` probe with `-32601 Method not found` in ~300 ms, but 2.1.4 does not fall back to the classic handshake reliably.

`~/opencode.json` now contains:

```json
{
  "mcp": {
    "servers": {
      "backoffice": {
        "type": "remote",
        "url": "https://backoffice.cv/mcp",
        "protocol": "legacy"
      }
    }
  }
}
```

The same entry was added to the global `~/.config/opencode/opencode.jsonc` so the server is also available from `~/backoffice-ai` (a project-local `~/opencode.json` is not discovered when the working directory is the repo). After the change, `opencode mcp list` reports `✓ backoffice connected` from both directories, and Code Mode exposes all 31 tools. An update to 2.4.1 is available; keep `legacy` until `auto` is retested on 2.4.1.

## Further findings

- **Coverage — obligations/Studio positive paths are unverified.** Invoices, bills, work orders, receipts, jobs, time, quotes only exercised empty-set, filter, and foreign-ID paths. Invoice totals, void handling, overdue, bill/work-order/vendor ownership, OCR flags, quote cost redaction, and time-job redaction need a seeded account with a second tenant.
- **Scope UX — write tools are advertised under a read-only grant.** 10 of 31 tools require `finance:write`; all correctly return 403 `insufficient_scope` with a standards-compliant `WWW-Authenticate` scope hint, but the JSON body is bare. Filter the catalog by granted scope or return "Reconnect with finance:write" so agents do not retry blindly.
- **Protocol polish — no typed outputs.** Every tool returns one `text` item of JSON; there is no `outputSchema`, `structuredContent`, or `title`. Typed clients must parse strings and cannot validate shapes.
- **Product parity — property operations are the largest gap.** 19 property projects, but no units/leases/tenants/maintenance/messages reads; `list_projects` is identity-only. `summarize_transactions` is per-currency, not per-project, so "P&L by property" requires paging 1,874 rows. There is no amount sort/top-N, no vendor list, and no invoice/bill detail.
- **Consistency — silent-empty vs not-found differs by domain.** Obligations, Studio, and export return `Record not found.` for a missing/foreign filter ID; `list_transactions`, `summarize_transactions`, and `list_categories` return an empty result. A typo can look like "no data".
- **Docs polish — two terse descriptions.** `list_category_groups` and `list_payees` are much thinner than the other read tools.

## Verified non-issues

- 366-day caps are documented and enforced on export/rule/time/obligations; transactions and summaries are intentionally uncapped.
- All 10 write tools are blocked with 403; no mutation occurred.
- A foreign `projectId` on `list_transactions` returns empty, not another tenant's rows (ownership predicate is applied).
- `amountMin > amountMax` is rejected, not silently swapped.
- Dates are inclusive UTC days; `dateFrom = dateTo` works; the prior day is excluded.
- Pagination over 1,874 rows is unique, stable, and terminates; `nextPage` is a page number.
- `list`/`summarize` agree to the cent; export preview matches the scoped summary; rule preview partitions `current`/`legacy`/`uncategorized` and respects AND/OR/amount operators.
- Export transfer exclusion is real: 8 accounts change totals when categorized transfers are excluded.
- Empty export still returns `0.00` currency buckets and `rowCount: 0` coverage rows.
- No response contained a bearer token, email address, OCR text, quote cost/margin, or bank credential.
- 25 mixed concurrent reads: no 429/5xx, all identical payloads for identical calls.

## Recommended order

1. **Fix `search` escaping and add regression tests** (the only correctness defect).
2. **Seed a disposable two-tenant account** with invoices, bills, work orders, receipts, jobs, time, and quotes; run this battery against it.
3. **Add `outputSchema` + `structuredContent`** to the 21 read tools.
4. **Property reads + per-project summary + top-N/sort**; add `list_vendors`, `get_invoice`, `get_bill`.
5. **Scope-aware catalog** (hide write tools without `finance:write`) and an actionable denial message.
6. Keep `protocol: "legacy"` until OpenCode 2.4.1 is retested; then try `auto`.

## Method and artifacts

- Live endpoint, read-only, existing OAuth credential refreshed through the stored refresh token; the rotated credential was written back to OpenCode so the login remains valid.
- Harness and raw results (no secrets): disposable temp directory used for the run. Tokens were not written to this repository and temporary credential files were deleted after the audit.
- The official `@modelcontextprotocol/sdk` 1.27.1 client connected in 543 ms, listed 31 tools, and completed `list_projects` successfully — confirming the server is a compliant Streamable HTTP MCP endpoint independent of any one client.

## Follow-up implementation (2026-11-29)

Branch: `fix/mcp-audit-followups`. Property parity (units/leases/tenants/maintenance/messages, per-project summary, amount sort/top-N, vendor list, invoice/bill detail) is intentionally deferred.

| Finding | Status | Change |
| --- | --- | --- |
| `search` LIKE wildcards | Fixed | `escapeLike()` escapes `\`, `%`, `_` before Prisma `contains`; regression tests cover `%`, `_`, `\`, `Z%le`, and normal text. |
| Write tools advertised without `finance:write` | Fixed | The route now chooses a read-only catalog (21 tools with both opt-in flags; 12 in the base catalog) or the full catalog (31; 22 base) from verified token scopes; a stale client gets the normal unknown-tool error. The `403` + `WWW-Authenticate` challenge remains for missing scopes, with an `error_description` that points at the challenge. |
| No `title` / `outputSchema` / `structuredContent` | Fixed | All 31 tools have titles; the 21 read tools declare Zod output schemas and return `structuredContent` alongside the JSON text block. |
| Silent-empty vs not-found | Fixed | `list_transactions`, `summarize_transactions` and `list_categories` now return `Record not found.` for a missing/foreign explicit filter ID. Virtual default category IDs are allowed. |
| Terse descriptions | Fixed | `list_category_groups`, `list_categories` and `list_payees` now document ordering and follow-up lookups. |
| Obligations/Studio positive paths unverified live | Addressed | The two-tenant mocked suite now validates the new output schemas and covers owned/foreign rows, redaction, totals, void/overdue, quote costing and time-job redaction. `pnpm seed:mcp-test` + [`docs/mcp-test-account.md`](mcp-test-account.md) seed a disposable loopback `_test` database for a live run, with explicit guardrails; no production rows were created. |

Verification: `pnpm test` 75 files / 1002 tests passed. `pnpm exec tsc --noEmit`, `pnpm lint` (0 errors), `pnpm build`, `pnpm test:tz`, `pnpm run build:capabilities --check` and `git diff --check` passed. No DDL or Clerk change was made.

### Deployment

- PR [#5](https://github.com/takingbackfunday/backoffice-ai/pull/5), merge `c18b43f`; follow-up docs commit `db13f2d`.
- CI and Fly deploy on `main` both succeeded (see the `Deploy to Fly.io` run for the current image).
- `/api/health` = 200. Both `MCP_OBLIGATIONS_READS_ENABLED` and `MCP_STUDIO_READS_ENABLED` remain deployed.
- Live read-only catalog: **21 tools**; no `create_*`/`update_*` tools.
- Live `search`: `"%"` → 0 rows (was 1,101), `"Z%le"` → 0 rows, `"Zelle"` → matches; `title`, `outputSchema` and `structuredContent` are present.
- A read-only OpenCode session must reconnect or `/reload` to drop the previously cached write tools.
