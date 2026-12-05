import { isScheduleUnit, needsAttribution, type AccountingRole } from '@/lib/workspaces/accounting-role'

export type AttributionWorkspace = { id: string; type: string; accountingRole: AccountingRole }
export type AttributionTarget = AttributionWorkspace & { name: string; address: string | null }
export type AttributionRow = {
  id: string; project: AttributionWorkspace | null; payeeId: string | null; currency: string
  amountCents: number; date: string; description: string; notes: string | null; linked: boolean
}

const streetSuffixes = new Set([
  'st', 'street', 'rd', 'road', 'ln', 'lane', 'ave', 'avenue', 'dr', 'drive', 'ct', 'court',
  'blvd', 'boulevard', 'pl', 'place', 'way', 'cir', 'circle', 'trl', 'trail', 'pkwy', 'parkway',
  'ter', 'terrace', 'loop', 'hwy', 'highway',
])
const words = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

function withoutSuffix(parts: string[]) {
  return parts.length > 1 && streetSuffixes.has(parts[parts.length - 1]) ? parts.slice(0, -1) : parts
}

// Whole-token matches also recognize spacing variants such as Rockbluff / Rock Bluff.
function hasNameAt(tokens: string[], name: string, start: number): boolean {
  if (name.length < 3 || !/\p{L}/u.test(name)) return false
  let joined = ''
  for (let i = start; i < tokens.length && joined.length < name.length; i++) {
    joined += tokens[i]
    if (joined === name) return true
    if (!name.startsWith(joined)) break
  }
  return false
}

function addressParts(address: string | null) {
  const parts = words(address?.split(/[,\n]/, 1)[0] ?? '')
  const suffix = parts.findIndex((word, index) => index > 1 && streetSuffixes.has(word))
  return /^\d+$/.test(parts[0] ?? '')
    ? { number: parts[0], name: parts.slice(1, suffix < 0 ? undefined : suffix).join('') }
    : null
}

const reasons = {
  MEMO_ADDRESS: 'The description or notes contain the property street number and name.',
  MEMO_NAME: 'The description or notes contain the property name.',
  PAYEE_AMOUNT: 'An earlier same-payee transaction in this currency and direction was within 1% of the amount.',
  PAYEE_DOMINANCE: 'This property accounts for at least 80% of three or more earlier attributed rows for the payee in this currency and direction.',
} as const

type Suggestion = {
  transactionId: string; targetWorkspaceId: string; confidence: 'HIGH' | 'MEDIUM'; evidence: string[]
}
type Exception = { transactionId: string; reason: 'LINKED_RECORD' | 'AMBIGUOUS' | 'NO_SIGNAL' }

function historyKey(row: AttributionRow) {
  return JSON.stringify([row.payeeId, row.currency, Math.sign(row.amountCents)])
}

export function suggestPropertyAttribution(rows: AttributionRow[], targets: AttributionTarget[], history: AttributionRow[]) {
  const suggestions: Suggestion[] = []
  const exceptions: Exception[] = []
  const properties = targets.filter(isScheduleUnit).map(project => ({
    id: project.id, name: withoutSuffix(words(project.name)).join(''), address: addressParts(project.address),
  }))
  const historyByPayee = new Map<string, AttributionRow[]>()
  for (const row of history) {
    if (!row.payeeId || !row.project || !isScheduleUnit(row.project) || !row.amountCents) continue
    const key = historyKey(row)
    const matches = historyByPayee.get(key) ?? []
    matches.push(row)
    historyByPayee.set(key, matches)
  }

  for (const row of rows) {
    const unattributed = needsAttribution(row.project)
    if (!unattributed && !isScheduleUnit(row.project)) continue
    const fields = [words(row.description), words(row.notes ?? '')]
    const addressMatches = properties.filter(({ address }) => address && fields.some(tokens =>
      tokens.some((part, index) => part === address.number && hasNameAt(tokens, address.name, index + 1))))
    const memoMatches = addressMatches.length ? addressMatches : properties.filter(({ name, address }) =>
      fields.some(tokens => tokens.some((_, index) => {
        const preceding = tokens[index - 1]
        return (!address || !/^\d+$/.test(preceding ?? '') || preceding === address.number) && hasNameAt(tokens, name, index)
      })))
    if (!unattributed && !memoMatches.some(match => match.id !== row.project?.id)) continue

    const except = (reason: Exception['reason']) => exceptions.push({ transactionId: row.id, reason })
    const suggest = (targetWorkspaceId: string, confidence: Suggestion['confidence'], reason: keyof typeof reasons) =>
      suggestions.push({ transactionId: row.id, targetWorkspaceId, confidence, evidence: [reasons[reason]] })
    if (row.linked) { except('LINKED_RECORD'); continue }
    if (memoMatches.length > 1) { except('AMBIGUOUS'); continue }
    if (memoMatches.length === 1) {
      suggest(memoMatches[0].id, 'HIGH', addressMatches.length ? 'MEMO_ADDRESS' : 'MEMO_NAME')
      continue
    }
    const conflictingAddress = properties.some(({ name, address }) => address && fields.some(tokens =>
      tokens.some((part, index) => /^\d+$/.test(part) && part !== address.number && hasNameAt(tokens, name, index + 1))))
    if (conflictingAddress) { except('NO_SIGNAL'); continue }

    const prior = row.payeeId ? (historyByPayee.get(historyKey(row)) ?? []).filter(past => past.date < row.date) : []
    const recurring = new Set(prior.filter(past =>
      Math.abs(row.amountCents - past.amountCents) * 100 <= Math.abs(past.amountCents)).map(past => past.project!.id))
    if (recurring.size > 1) { except('AMBIGUOUS'); continue }
    if (recurring.size === 1) {
      const [target] = recurring
      if (properties.some(property => property.id === target)) suggest(target, 'MEDIUM', 'PAYEE_AMOUNT')
      else except('NO_SIGNAL')
      continue
    }

    const counts = new Map<string, number>()
    for (const past of prior) counts.set(past.project!.id, (counts.get(past.project!.id) ?? 0) + 1)
    const dominant = [...counts].find(([id, count]) => count >= 3 && count * 5 >= prior.length * 4 && properties.some(property => property.id === id))
    if (dominant) suggest(dominant[0], 'MEDIUM', 'PAYEE_DOMINANCE')
    else except('NO_SIGNAL')
  }

  return { suggestions, exceptions }
}
