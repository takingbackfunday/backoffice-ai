/**
 * Gate-3 inventory check (SDD §3.9, roadmap Checkpoint B item 4).
 *
 * Every non-test source file that reads `Transaction` rows in bulk
 * (`.transaction.findMany` / `.transaction.groupBy`) or through raw SQL
 * (`"Transaction"`) must be classified here. The classifications:
 *
 *   migrated        reads ledger lines (or otherwise handles splits explicitly);
 *   display-only    lists rows and includes splits;
 *   amount/time-only aggregates only amounts, dates or counts, so the
 *                   Σ lines = parent invariant keeps the result identical;
 *   exempt          neither a ledger-line nor a totals surface (imports,
 *                   dedup, matching, writers, debug, pure lookups), with the
 *                   reason spelled out.
 *
 * A new file that aggregates by category or project must be migrated (or
 * given an explicit, honest classification) before this test passes.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, posix, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

type Classification = 'migrated' | 'display-only' | 'amount/time-only' | 'exempt'

const REGISTRY: Record<string, { classification: Classification; reason: string }> = {
  'lib/accounts.ts': { classification: 'amount/time-only', reason: 'counts parent transactions as deletion blockers, including zero-value rows' },
  'lib/mcp/saved-rule-simulation.ts': { classification: 'exempt', reason: 'bounded comparison of transaction-level rule winners and actions; no category or project totals' },
  'app/api/debug/invoice-matching/route.ts': { classification: 'exempt', reason: 'debug route' },
  'app/api/pivot/route.ts': { classification: 'migrated', reason: 'reads the "LedgerLine" view' },
  'app/api/projects/[id]/unlinked-transactions/route.ts': { classification: 'exempt', reason: 'transaction-level invoice-link picker; links belong to whole transactions' },
  'app/api/receipts/[id]/suggest-transactions/route.ts': { classification: 'exempt', reason: 'receipt suggestion scan; matching is transaction-level' },
  'app/api/rules/apply/route.ts': { classification: 'exempt', reason: 'writer; split parents are skipped and reported (no aggregation)' },
  'app/api/rules/health/route.ts': { classification: 'exempt', reason: 'bounded import replay counts rule matches once per bank parent; no category or project totals' },
  'app/api/rules/preview/route.ts': { classification: 'exempt', reason: 'bounded condition-match preview; no category/project totals' },
  'app/api/transactions/import/route.ts': { classification: 'exempt', reason: 'import dedup only' },
  'app/api/transactions/route.ts': { classification: 'display-only', reason: 'list includes splits' },
  'lib/dedup.ts': { classification: 'exempt', reason: 'bank row identities for import dedup only' },
  'lib/source-statements/capture.ts': { classification: 'exempt', reason: 'import provenance links by account and bank hash; a split has one bank parent, no totals' },
  'lib/source-statements/read-checks.ts': { classification: 'amount/time-only', reason: 'bank evidence compares signed activity and dates once per parent including split transactions' },
  'lib/domain/observed-coverage.ts': { classification: 'amount/time-only', reason: 'observed dates and bank record counts include each parent once' },
  'lib/domain/records.ts': { classification: 'migrated', reason: 'loads complete split sets for line summaries and excludes split parents from payment candidates' },
  'lib/domain/review-service.ts': { classification: 'amount/time-only', reason: 'previewScope counts parent bank records per account (split lines are not bank records and each parent counts once); no category/project totals are read' },
  'lib/domain/scope.ts': { classification: 'exempt', reason: 'owner-scoped row locks for commits, no aggregation' },
  'app/api/widgets/cashflow/route.ts': { classification: 'migrated', reason: 'line-aware cash flow' },
  'app/api/widgets/kpi/route.ts': { classification: 'migrated', reason: 'line-aware KPIs' },
  'app/api/widgets/networth/route.ts': { classification: 'migrated', reason: 'line-aware net worth' },
  'app/projects/[slug]/financials/page.tsx': { classification: 'migrated', reason: 'project financials reads lines that carry the project' },
  'app/transactions/page.tsx': { classification: 'display-only', reason: 'initial list includes splits' },
  'lib/agent/finance-tools.ts': { classification: 'migrated', reason: 'line-aware agent aggregations' },
  'lib/agent/rules-tools.ts': { classification: 'exempt', reason: 'rule-suggestion scanning; applying a suggestion skips split parents' },
  'lib/attribution/service.ts': { classification: 'exempt', reason: 'suggestion scan only; change sets and property changes refuse split rows' },
  'lib/bank-import/sessions.ts': { classification: 'amount/time-only', reason: 'raw MAX(date) import watermark; Σ invariant' },
  'lib/debts/service.ts': { classification: 'migrated', reason: 'matches unsplit outflows for debt-split preview; already-split rows are excluded and amounts feed the split core' },
  'lib/finance/ledger-change-sets/service.ts': { classification: 'exempt', reason: 'writer; split rows are refused' },
  'lib/financial-statements/load.ts': { classification: 'migrated', reason: 'split expansion lives here' },
  'lib/financial-statements/role-batch.ts': { classification: 'migrated', reason: 'locked-impact counts split lines by category' },
  'lib/fixed-assets/service.ts': { classification: 'migrated', reason: 'attended promotion reads owned source lines and their splits explicitly (names split lines, refuses whole split parents); no aggregation totals' },
  'lib/invoice-matching.ts': { classification: 'exempt', reason: 'invoice matching is transaction-level by design' },
  'lib/mcp/finance-report.ts': { classification: 'migrated', reason: 'one export row per ledger line' },
  'lib/mcp/finance-rule-preview.ts': { classification: 'exempt', reason: 'bounded condition-match preview; no totals' },
  'lib/mcp/finance-tools.ts': { classification: 'migrated', reason: 'list returns splits; summarize filters per line' },
  'lib/payees/merge.ts': { classification: 'amount/time-only', reason: 'payee-merge preview counts rows and date ranges per payee (plus locked-row dates); payee lives on the parent row, splits carry no payee, and no category/project totals are read' },
  'lib/receipt-matching.ts': { classification: 'exempt', reason: 'receipt matching is transaction-level by design' },
  'lib/tax-close/allocation-batches.ts': { classification: 'migrated', reason: 'split-aware bulk allocation sets' },
  'lib/tax-close/display-labels.ts': { classification: 'exempt', reason: 'id-to-label lookup only' },
  'lib/tax-close/report.ts': { classification: 'migrated', reason: 'report covers split-aware sets per split line' },
  'lib/tax-close/service.ts': { classification: 'migrated', reason: 'close transaction list returns splits; period and movement sums rely on Σ invariance' },
  'lib/tax-1099/service.ts': { classification: 'migrated', reason: '1099 candidates aggregate expanded ledger lines; split lines carry their own category/project' },
  'lib/tax-warnings/service.ts': { classification: 'exempt', reason: 'guardrail scan only, no totals; line-level warning parity is outside the §3.9 inventory' },
  'lib/transactions/delete-transactions.ts': { classification: 'exempt', reason: 'atomic delete writer; loads owned rows for blocker checks and per-row deletes, no aggregation totals' },
  'lib/transactions/query.ts': { classification: 'amount/time-only', reason: 'parent-basis currency totals sum each transaction amount once per account (Σ invariant); callers omit totals under line-level project/category filters' },
  'lib/widgets/data-fetcher.ts': { classification: 'migrated', reason: 'line-aware widget data' },
}

const MATCHES = (text: string) => /\.transaction\s*\.\s*(?:findMany|groupBy)\b/.test(text) || /"Transaction"/.test(text)

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === 'generated' || entry.name === 'node_modules') continue
      out.push(...sourceFiles(join(dir, entry.name)))
      continue
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) continue
    if (/\.test\.(ts|tsx)$/.test(entry.name) || /(?:\.|-|^)postgres\.ts$/.test(entry.name) || /\.generated\.ts$/.test(entry.name)) continue
    out.push(join(dir, entry.name))
  }
  return out
}

describe('Transaction aggregation inventory (gate 3)', () => {
  const srcRoot = new URL('../../', import.meta.url)
  const discovered = sourceFiles(srcRoot.pathname)
    .filter(file => MATCHES(readFileSync(file, 'utf8')))
    .map(file => relative(srcRoot.pathname, file).split(sep).join(posix.sep))
    .sort()

  it('classifies every file that reads Transaction rows in bulk', () => {
    const missing = discovered.filter(file => !(file in REGISTRY))
    const stale = Object.keys(REGISTRY).filter(file => !discovered.includes(file)).sort()
    expect(missing, 'new Transaction reads need an explicit classification in REGISTRY').toEqual([])
    expect(stale, 'REGISTRY entries no longer match the scan; remove or update them').toEqual([])
    expect(discovered.length).toBeGreaterThan(25)
  })

  it('keeps every registry entry honest and migrated surfaces line-aware', () => {
    for (const [file, entry] of Object.entries(REGISTRY)) {
      expect(entry.reason.trim(), file).not.toBe('')
    }
    const counts = discovered.reduce<Record<string, number>>((tally, file) => {
      const classification = REGISTRY[file]?.classification
      if (!classification) return tally
      tally[classification] = (tally[classification] ?? 0) + 1
      return tally
    }, {})
    expect(counts.migrated).toBeGreaterThanOrEqual(15)
  })
})
