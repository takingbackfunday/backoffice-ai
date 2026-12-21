/**
 * Additive canonical project aliases for MCP structured output (SDD Task 4.1,
 * Phase 4 Step A). Handlers still emit legacy `workspace*` keys; this helper
 * copies each declared legacy value onto its canonical counterpart
 * (`workspaceId` -> `projectId`, `targetWorkspaceIds` -> `targetProjectIds`,
 * `personalWorkspaceIds` -> `personalProjectIds`,
 * `derivedWorkspaceId` -> `derivedProjectId`, plus the singular
 * `targetWorkspaceId` -> `targetProjectId`) so both keys validate and reach
 * clients side by side during the transition. Legacy keys are never removed.
 *
 * Schema-directed by design: only the explicitly declared object sites in
 * `SITES` below are visited (mirroring the declared shapes in
 * `output-schemas.ts`). The walk never descends into opaque JSON
 * (`z.unknown()` payloads, snapshots, receipts, before/after state),
 * fingerprints/hashes, loose objects, or dynamic-key records
 * (`customWeights`, `propertyOwners`, ...), whose keys are project IDs by
 * value and must stay untouched. Input is never mutated: site objects on a
 * mapped path are shallow-copied copy-on-write and every untouched branch
 * keeps its original reference. An already-present canonical key is never
 * overwritten. Call after date serialization (`replaceDatesWithIsoStrings`).
 */

type Site = readonly string[]

const ALIASES = [
  { legacy: 'workspaceId', canonical: 'projectId' },
  { legacy: 'targetWorkspaceId', canonical: 'targetProjectId' },
  { legacy: 'targetWorkspaceIds', canonical: 'targetProjectIds' },
  { legacy: 'personalWorkspaceIds', canonical: 'personalProjectIds' },
  // No current MCP output schema declares `derivedWorkspaceId`, so this pair
  // is inert until one does; it is supported at declared sites only.
  { legacy: 'derivedWorkspaceId', canonical: 'derivedProjectId' },
] as const

/**
 * Declared object sites per tool, derived from `toolOutputs` in
 * `output-schemas.ts`. A trailing `[]` segment maps over an array; an empty
 * site (`[]`) targets the root object itself. Sites pointing at absent,
 * null, or non-array values are no-ops.
 */
const SITES: Readonly<Record<string, readonly Site[]>> = {
  suggest_property_attribution: [['suggestions[]']],
  preview_bulk_allocation: [['candidates[]'], ['groups[]']],
  propose_bulk_allocation: [['groups[]']],
  get_bulk_allocation_batch: [['groups[]'], ['summary', 'groups[]']],
  resolve_bulk_allocation_batch: [['groups[]']],
  get_deposit_rollforward: [[]],
  get_transaction_splits: [['splits[]']],
  set_transaction_splits: [['splits[]']],
  get_escrow_rollforward: [[]],
  list_tax_closes: [['items[]']],
  create_tax_close: [[]],
  update_tax_close: [[]],
  list_close_transactions: [['items[]', 'allocation', 'lines[]'], ['items[]', 'splits[]']],
  apply_allocation: [['lines[]']],
  triage_tax_close_scope: [['existingCloses[]'], ['workspaceClues[]']],
  get_close_status: [[]],
  preview_allocation: [
    ['proposed', 'propertyTotals[]'],
    ['delta', 'propertyTotals[]'],
  ],
  preview_tax_close: [
    [],
    ['reconciliation'],
    ['propertyTotals[]'],
    ['sharedOverheadTotals[]'],
    ['nonCashAdjustments[]'],
    ['scheduleE', 'properties[]'],
    ['scheduleE', 'properties[]', 'line19Detail[]'],
    ['scheduleE', 'sharedOverhead'],
    ['scheduleE', 'sharedOverhead', 'line19Detail[]'],
    ['prorationSchedule', 'weights[]'],
    ['prorationSchedule', 'allocations[]'],
  ],
  preview_schedule_e: [
    ['scheduleE', 'properties[]'],
    ['scheduleE', 'properties[]', 'line19Detail[]'],
    ['scheduleE', 'sharedOverhead'],
    ['scheduleE', 'sharedOverhead', 'line19Detail[]'],
    ['prorationSchedule', 'weights[]'],
    ['prorationSchedule', 'allocations[]'],
  ],
  preview_overhead_proration: [
    ['policy'],
    ['result', 'weights[]'],
    ['result', 'allocations[]'],
  ],
  list_fixed_assets: [['items[]']],
  create_fixed_asset: [[]],
  preview_depreciation_schedule: [['asset']],
  list_mileage_trips: [['items[]']],
  create_mileage_trip: [[]],
  summarize_mileage: [['periods[]']],
  get_transaction_change_set_review: [
    ['rows[]', 'before'],
    ['rows[]', 'after'],
    ['groups[]', 'rows[]', 'before'],
    ['groups[]', 'rows[]', 'after'],
  ],
  list_financial_statement_sets: [['items[]']],
  create_financial_statement_set: [[]],
  update_financial_statement_set: [[]],
  list_debts: [['items[]']],
  create_debt: [[]],
  update_debt: [[]],
  list_balance_items: [['items[]']],
  create_balance_item: [[]],
  update_balance_item: [[]],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function addAliases(value: unknown): unknown {
  if (!isRecord(value)) return value
  let result: Record<string, unknown> | undefined
  for (const { legacy, canonical } of ALIASES) {
    if (!Object.hasOwn(value, legacy) || Object.hasOwn(value, canonical)) continue
    const legacyValue = value[legacy]
    if (typeof legacyValue !== 'string' && legacyValue !== null && !Array.isArray(legacyValue)) continue
    result ??= { ...value }
    result[canonical] = Array.isArray(legacyValue) ? [...legacyValue] : legacyValue
  }
  return result ?? value
}

function mapAt(value: unknown, segments: readonly string[]): unknown {
  const head = segments[0]
  if (head === undefined) return addAliases(value)
  const rest = segments.slice(1)
  const isArraySegment = head.endsWith('[]')
  const key = isArraySegment ? head.slice(0, -2) : head
  if (!isRecord(value) || !Object.hasOwn(value, key)) return value
  const child = value[key]
  if (isArraySegment) {
    if (!Array.isArray(child)) return value
    let next: unknown[] | undefined
    for (let index = 0; index < child.length; index += 1) {
      const mapped = mapAt(child[index], rest)
      if (mapped !== child[index]) {
        next ??= [...child]
        next[index] = mapped
      }
    }
    return next ? { ...value, [key]: next } : value
  }
  const mapped = mapAt(child, rest)
  return mapped === child ? value : { ...value, [key]: mapped }
}

/**
 * Return `data` with additive canonical project keys copied from their legacy
 * counterparts at the declared sites for `toolName`. Unknown tools (and tools
 * whose output declares no legacy project keys) return `data` unchanged, by
 * reference. Never mutates `data`.
 */
export function withProjectOutput(toolName: string, data: unknown): unknown {
  const sites = SITES[toolName]
  if (!sites || sites.length === 0) return data
  let result = data
  for (const site of sites) result = mapAt(result, site)
  return result
}
