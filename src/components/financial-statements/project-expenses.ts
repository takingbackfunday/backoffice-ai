import type { ClassifiedLine, StatementsPreview } from '@/lib/financial-statements/types'
import { withholdOutOfScopeSplitEvidence } from '@/lib/financial-statements/evidence'
import type { ExpenseDetails } from './expense-detail'

type Category = ExpenseDetails['categories'][number]
type Detail = Category['lines'][number]
type Report = Pick<StatementsPreview, 'scope' | 'incomeStatement' | 'classified'> & {
  balanceSheet?: Pick<StatementsPreview['balanceSheet'], 'accounts'>
}

function detailFor(line: ClassifiedLine, bankAmountCents: number, linked: boolean): Detail {
  const evidence = line.evidence
  const base = { date: line.date, contributionCents: line.amountCents }
  if (!evidence || evidence.partialScope) {
    return { ...base, state: evidence ? 'withheld' : 'unavailable', links: [],
      bankAmountCents: null, description: null, payee: null }
  }

  const links: Detail['links'] = []
  if (!linked) {
    const tx = `/transactions/${encodeURIComponent(line.transactionId)}`
    links.push({ label: 'Current bank entry', href: tx })
    for (const [i, receiptId] of evidence.receiptIds.entries()) {
      const params = new URLSearchParams({ transactionId: line.transactionId, receiptId })
      links.push({ label: `Receipt ${i + 1}`, href: `/receipts?${params}` })
    }
    if (evidence.billId) {
      const params = new URLSearchParams({ billId: evidence.billId })
      links.push({ label: `Bill ${evidence.billNumber ?? ''}`.trim(), href: `${tx}?${params}` })
      if (evidence.workOrderId) {
        params.set('workOrderId', evidence.workOrderId)
        links.push({ label: 'Work order', href: `${tx}?${params}` })
      }
    }
  }
  return {
    ...base, state: 'available', bankAmountCents, links, description: evidence.description,
    payee: evidence.payee?.name ?? null,
    note: linked ? 'Same bank entry as above. Its links are shown once.'
      : links.length === 1 ? 'No receipt or bill recorded for this statement line.' : undefined,
  }
}

/** Same signed, in-period EXPENSE portions as buildIncomeStatement. Group by
 * parent first so a split's scope check never scans the entire report per category. */
export function projectExpenses({ scope, incomeStatement: statement, classified, balanceSheet }: Report, revision: string): ExpenseDetails {
  const accounts = new Set(scope.accountIds)
  const parents = new Map<string, ClassifiedLine[]>()
  const categories = new Map<string, Category>()
  const operating = new Set(statement.operatingExpenses.map(g => g.groupId))
  operating.delete('non-cash:escrow-disbursements')
  const names = balanceSheet?.accounts?.filter(a => accounts.has(a.accountId)).map(a => a.accountName)
  for (const line of classified) {
    const lines = parents.get(line.transactionId) ?? []
    lines.push(line)
    parents.set(line.transactionId, lines)
  }
  for (const lines of parents.values()) {
    const portions = new Map<string, ClassifiedLine[]>()
    let bankAmount = 0
    for (const line of lines) {
      bankAmount += line.amountCents
      if (line.bucket !== 'EXPENSE' || !line.groupId || !operating.has(line.groupId) ||
        !accounts.has(line.accountId) || line.date < statement.from || line.date > statement.to) continue
      const key = JSON.stringify([line.groupId, line.categoryId, line.categoryId === null ? line.categoryName : null])
      const selected = portions.get(key) ?? []
      selected.push(line)
      portions.set(key, selected)
      if (!categories.has(key)) categories.set(key, {
        groupId: line.groupId, categoryId: line.categoryId, categoryName: line.categoryName, amountCents: 0, lines: [],
      })
    }
    for (const [key, selected] of portions) {
      const category = categories.get(key)!
      for (const [i, line] of withholdOutOfScopeSplitEvidence(lines, selected).entries()) {
        category.amountCents += line.amountCents
        category.lines.push(detailFor(line, bankAmount, i > 0))
      }
    }
  }
  return {
    context: `${revision} · ${scope.entityName ?? 'Statement'} · ${statement.from} to ${statement.to} · `
      + `${accounts.size} selected account${accounts.size === 1 ? '' : 's'}`
      + (names?.length ? `: ${names.join(', ')}` : '') + '. Links open current records.',
    categories: [...categories.values()],
  }
}
