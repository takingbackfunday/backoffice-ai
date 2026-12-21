import { describe, expect, it } from 'vitest'
import { z } from 'zod/v4'
import { toolOutputs } from './output-schemas'
import { withProjectOutput } from './project-output'

const LOOPBACK = 'http://127.0.0.1/_test'

function outputSchema(toolName: string) {
  const schema = toolOutputs[toolName]
  if (!schema) throw new Error(`missing output schema for ${toolName}`)
  return schema
}

function outputJson(toolName: string): string {
  return JSON.stringify(z.toJSONSchema(outputSchema(toolName), { io: 'output' }))
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) deepFreeze(entry)
    Object.freeze(value)
  }
  return value
}

function asRecord(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>
}

const escrowPayload = {
  debtId: 'debt-1', debtLabel: 'Mortgage', taxYear: 2025, currency: 'USD',
  workspaceId: 'prop-1',
  opening: '0.00', increases: '100.00', disbursements: '0.00', refunds: '0.00',
  adjustments: '0.00', closing: '100.00',
  disbursementsByKind: { tax: '0.00', insurance: '0.00', pmi: '0.00', hoa: '0.00', other: '0.00' },
  negativeClosing: false, entryCount: 1, anchor: null, anchorComparisons: [],
}

const fixedAsset = {
  id: 'fa-1', workspaceId: 'prop-1', name: 'Boiler', assetClass: 'RENTAL_PERSONAL_PROPERTY',
  method: 'DB200', convention: 'HALF_YEAR', recoveryMonths: 60, currency: 'USD',
  placedInServiceDate: '2025-01-15', costBasisCents: 100_000, section179Cents: 0, bonusPct: 0,
  electionSource: null, priorAccumulatedDepreciationCents: 0, priorAsOfDate: null,
  disposedDate: null, saleProceedsCents: null, provenance: 'APP', evidence: null,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', depreciationEntryCount: 0,
}

const mileageTrip = {
  id: 'trip-1', workspaceId: 'prop-1', date: '2025-06-15', origin: 'Office', destination: 'Property',
  purpose: 'Inspection', miles: '10.00', milesHundredths: 1000, roundTrip: false, vehicleLabel: 'Truck',
  recordedAs: 'CONTEMPORANEOUS', provenance: 'APP', notes: null,
  createdAt: '2025-06-15T12:00:00.000Z', updatedAt: '2025-06-15T12:00:00.000Z',
}

const closeSummaryRow = {
  id: 'close-1', taxYear: 2025, workspaceId: 'prop-1', filingOwner: 'Owner',
  propertyOwners: { 'prop-1': 'Owner' }, accountIds: ['acct-1'], status: 'DRAFT',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}

const closeStatusPayload = {
  closeId: 'close-1', taxYear: 2025, workspaceId: 'prop-1', status: 'DRAFT',
  periods: [{ periodId: 'p1', accountId: 'acct-1', period: '2025-01', currency: 'USD', status: 'unverified' }],
  counts: { unverified: 1, reconciled: 0, owner_attested: 0, needs_review: 0, mismatched: 0 },
}

const allocationEffects = {
  rentIncomeCents: 260_000, expenseCents: 0, refundableDepositCents: 34_000,
  excludedCents: 0, unresolvedCents: 0,
  propertyTotals: [{ workspaceId: 'prop-1', rentIncomeCents: 260_000, expenseCents: 0, refundableDepositCents: 34_000 }],
  depositBalances: [{ depositRef: 'dep-1', deltaCents: 34_000 }],
}

const propertyScheduleE = {
  workspaceId: 'prop-1',
  lines: [{
    lineCode: 'LINE_3', lineNumber: 3, label: 'Rents received',
    directCashCents: 260_000, directNonCashCents: 0, proratedOverheadCents: 0, totalCents: 260_000,
  }],
  line19Detail: [{ workspaceId: 'prop-1', description: 'HOA dues', directCashCents: 0, directNonCashCents: 0, proratedOverheadCents: 0, totalCents: 0 }],
  line20TotalExpensesCents: 0, line21CandidateNetCents: 260_000,
}

const previewTaxClosePayload = {
  closeId: 'close-1', taxYear: 2025, workspaceId: 'prop-1',
  generatedAt: '2026-01-01T00:00:00.000Z',
  reconciliation: closeStatusPayload,
  bridge: {
    buckets: {
      candidate: { inflowCents: 260_000, outflowCents: 0, netCents: 260_000, count: 1 },
      excluded: { inflowCents: 0, outflowCents: 0, netCents: 0, count: 0 },
      unresolved: { inflowCents: 0, outflowCents: 0, netCents: 0, count: 0 },
    },
    candidateIncomeCents: 260_000, candidateExpenseCents: 0,
    grossNetCents: 260_000, accountedNetCents: 260_000, unresolvedNetCents: 0,
    ties: true, violations: [],
  },
  propertyTotals: allocationEffects.propertyTotals,
  depositBalances: allocationEffects.depositBalances,
  sharedOverheadTotals: [{ workspaceId: 'overhead-1', rentIncomeCents: 0, expenseCents: 5000, refundableDepositCents: 0 }],
  nonCashAdjustments: [{ kind: 'DEPOSIT_INCOME', id: 'adj-1', date: '2025-01-05', workspaceId: 'prop-1', amountCents: 2000, currency: 'USD', label: 'Deposit income' }],
  scheduleE: { disclaimer: 'test', properties: [propertyScheduleE], sharedOverhead: { ...propertyScheduleE, workspaceId: 'overhead-1' } },
  prorationSchedule: {
    method: 'EQUAL', timeWeighted: false, includeLand: false, revision: 1,
    weights: [{ workspaceId: 'prop-1', weight: '100', daysOwned: 365 }],
    allocations: [{ workspaceId: 'prop-1', lineCode: 'LINE_14_REPAIRS', description: null, amountCents: 100 }],
    pool: [{ lineCode: 'LINE_14_REPAIRS', description: null, totalCents: 100 }],
    warnings: [],
  },
  candidateTaxLines: { rentIncomeCents: 260_000, expenseCents: 0 },
  ownerAttestedPeriods: 0,
  unresolvedItems: [], unresolvedCount: 0,
  nextActions: [],
  priorityStatementAccount: null,
  movementReview: { proposedCount: 0, refundLabelConflictCount: 0, refundLabelConflicts: [] },
}

const bulkPreviewPayload = {
  closeId: 'close-1', year: 2025, selectedCount: 1, exceptionCount: 0, groupCount: 1, nextOffset: null,
  candidates: [{
    transactionId: 'tx-1', lineId: 'tx-1', splitId: null, workspaceId: 'prop-1',
    date: '2025-01-05', currency: 'USD', amount: '100.00', treatment: 'rent_income',
    offset: false, previewVersion: 'a'.repeat(64),
  }],
  groups: [{
    treatment: 'rent_income', workspaceId: 'prop-1', categoryId: 'cat-1', currency: 'USD',
    offset: false, count: 1, signedAmount: '100.00', exampleIds: ['tx-1'],
  }],
  exceptions: [{ transactionId: 'tx-2', reason: 'missing', currency: 'USD', amount: '0.00' }],
}

const allocationReceiptPayload = {
  id: '11111111-1111-4111-8111-111111111111', closeId: 'close-1', status: 'pending',
  selectedCount: 1, exceptionCount: 0, reviewPath: '/_test/review',
  expiresAt: '2026-01-01T00:30:00.000Z', resolvedAt: null, revertedAt: null,
  groups: bulkPreviewPayload.groups,
}

describe('withProjectOutput', () => {
  it('adds projectId beside workspaceId at the root without mutating frozen input', () => {
    const input = deepFreeze({ ...escrowPayload, anchorComparisons: [] })
    const result = withProjectOutput('get_escrow_rollforward', input) as typeof escrowPayload & { projectId?: string }
    expect(result).not.toBe(input)
    expect(result.workspaceId).toBe('prop-1')
    expect(result.projectId).toBe('prop-1')
    expect(asRecord(input).projectId).toBeUndefined()
    // Untouched branches keep their references.
    expect(result.disbursementsByKind).toBe(input.disbursementsByKind)
    expect(result.anchorComparisons).toBe(input.anchorComparisons)
  })

  it('copies null assignments as canonical nulls', () => {
    const result = asRecord(withProjectOutput('get_escrow_rollforward', { ...escrowPayload, workspaceId: null }))
    expect(result.projectId).toBeNull()
    expect(result.workspaceId).toBeNull()
  })

  it('returns the same reference when no legacy key or site applies', () => {
    const noLegacy = { debtId: 'debt-1' }
    expect(withProjectOutput('get_escrow_rollforward', noLegacy)).toBe(noLegacy)
    const unknownTool = { workspaceId: 'prop-1' }
    expect(withProjectOutput('not_a_tool', unknownTool)).toBe(unknownTool)
    const noSites = { items: [{ workspaceId: 'prop-1' }] }
    expect(withProjectOutput('list_projects', noSites)).toBe(noSites)
    expect(withProjectOutput('get_escrow_rollforward', null)).toBeNull()
    expect(withProjectOutput('get_escrow_rollforward', 'text')).toBe('text')
    expect(withProjectOutput('get_escrow_rollforward', [1, 2])).toEqual([1, 2])
  })

  it('never overwrites an existing canonical key', () => {
    const input = { ...escrowPayload, projectId: 'canonical-1' }
    expect(withProjectOutput('get_escrow_rollforward', input)).toBe(input)
  })

  it('maps page items and leaves sibling branches reference-identical', () => {
    const input = deepFreeze({ items: [fixedAsset, { ...fixedAsset, id: 'fa-2', workspaceId: null }], nextPage: null })
    const result = withProjectOutput('list_fixed_assets', input) as { items: Array<Record<string, unknown>>; nextPage: null }
    expect(result.items[0].projectId).toBe('prop-1')
    expect(result.items[0].workspaceId).toBe('prop-1')
    expect(result.items[1].projectId).toBeNull()
    expect(result.items).not.toBe(input.items)
    expect(result.items[0]).not.toBe(input.items[0])
  })

  it('maps nested declared sites in preview_tax_close', () => {
    const result = withProjectOutput('preview_tax_close', previewTaxClosePayload) as typeof previewTaxClosePayload & Record<string, never>
    const typed = result as unknown as {
      projectId?: string
      reconciliation: { projectId?: string }
      propertyTotals: Array<{ projectId?: string }>
      sharedOverheadTotals: Array<{ projectId?: string }>
      nonCashAdjustments: Array<{ projectId?: string }>
      scheduleE: {
        properties: Array<{ projectId?: string; line19Detail: Array<{ projectId?: string }> }>
        sharedOverhead: { projectId?: string; line19Detail: Array<{ projectId?: string }> } | null
      }
      prorationSchedule: { weights: Array<{ projectId?: string }>; allocations: Array<{ projectId?: string }> }
    }
    expect(typed.projectId).toBe('prop-1')
    expect(typed.reconciliation.projectId).toBe('prop-1')
    expect(typed.propertyTotals[0].projectId).toBe('prop-1')
    expect(typed.sharedOverheadTotals[0].projectId).toBe('overhead-1')
    expect(typed.nonCashAdjustments[0].projectId).toBe('prop-1')
    expect(typed.scheduleE.properties[0].projectId).toBe('prop-1')
    expect(typed.scheduleE.properties[0].line19Detail[0].projectId).toBe('prop-1')
    expect(typed.scheduleE.sharedOverhead?.projectId).toBe('overhead-1')
    expect(typed.scheduleE.sharedOverhead?.line19Detail[0].projectId).toBe('prop-1')
    expect(typed.prorationSchedule.weights[0].projectId).toBe('prop-1')
    expect(typed.prorationSchedule.allocations[0].projectId).toBe('prop-1')
    // Legacy keys alongside canonical, original untouched.
    expect(typed.scheduleE.properties[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(asRecord(previewTaxClosePayload).projectId).toBeUndefined()
  })

  it('treats the proration error variant and null policy/result as no-ops', () => {
    const errorVariant = { closeId: 'close-1', policy: null, result: null, error: 'boom' }
    expect(withProjectOutput('preview_overhead_proration', errorVariant)).toBe(errorVariant)
    const withErrorSchedule = {
      closeId: 'close-1', taxYear: 2025,
      scheduleE: { disclaimer: 't', properties: [], sharedOverhead: null },
      prorationSchedule: { revision: 1, method: 'EQUAL', error: 'nope' },
    }
    const mapped = asRecord(withProjectOutput('preview_schedule_e', withErrorSchedule))
    expect(mapped.prorationSchedule).toBe(withErrorSchedule.prorationSchedule)
  })

  it('copies target and personal arrays without touching dynamic-key records', () => {
    const policy = { method: 'EQUAL', targetWorkspaceIds: ['prop-1', 'prop-2'], customWeights: { 'prop-1': 1 }, revision: 1 }
    const prorationInput = { closeId: 'close-1', policy, result: null, error: null }
    const mapped = withProjectOutput('preview_overhead_proration', prorationInput) as typeof prorationInput & {
      policy: typeof policy & { targetProjectIds?: string[] }
    }
    expect(mapped.policy.targetProjectIds).toEqual(['prop-1', 'prop-2'])
    expect(mapped.policy.targetProjectIds).not.toBe(policy.targetWorkspaceIds)
    expect(mapped.policy.customWeights).toBe(policy.customWeights)

    const closeRow = { ...closeSummaryRow, propertyOwners: { 'prop-1': 'Owner' } }
    const closes = withProjectOutput('list_tax_closes', { items: [closeRow], nextPage: null }) as {
      items: Array<typeof closeRow & { projectId?: string }>
    }
    expect(closes.items[0].projectId).toBe('prop-1')
    expect(closes.items[0].propertyOwners).toBe(closeRow.propertyOwners)
    expect(Object.keys(closes.items[0].propertyOwners)).toEqual(['prop-1'])

    const sets = withProjectOutput('list_financial_statement_sets', {
      items: [{ id: 'set-1', personalWorkspaceIds: ['personal-1'] }], nextPage: null,
    }) as { items: Array<{ personalProjectIds?: string[] }> }
    expect(sets.items[0].personalProjectIds).toEqual(['personal-1'])
  })

  it('maps change-set before/after sides, triage clues, and close-transaction lines', () => {
    const values = { categoryId: 'c1', legacyCategory: null, workspaceId: 'prop-1', categoryName: 'Rent', projectName: 'P1' }
    const review = {
      summary: { id: 'cs-1' }, reviewVersion: 'v1', isStale: false,
      rows: [{ id: 'r1', before: values, after: values, fingerprint: 'fp-1' }],
      groups: [{ project: { id: 'prop-1', name: 'P1' }, rows: [{ id: 'r2', before: values, after: { ...values, workspaceId: null } }] }],
    }
    const mappedReview = withProjectOutput('get_transaction_change_set_review', review) as typeof review & {
      rows: Array<{ before: { projectId?: string | null }; after: { projectId?: string | null }; fingerprint: string }>
      groups: Array<{ rows: Array<{ after: { projectId?: string | null } }> }>
    }
    expect(mappedReview.rows[0].before.projectId).toBe('prop-1')
    expect(mappedReview.rows[0].after.projectId).toBe('prop-1')
    expect(mappedReview.rows[0].fingerprint).toBe('fp-1')
    expect(mappedReview.groups[0].rows[0].after.projectId).toBeNull()

    const triage = {
      existingCloses: [{ closeId: 'c1', workspaceId: null }],
      workspaceClues: [{ workspaceId: 'prop-9', name: 'N', code: 'C', ledgerRows: 3 }],
    }
    const mappedTriage = withProjectOutput('triage_tax_close_scope', triage) as {
      existingCloses: Array<{ projectId?: string | null }>
      workspaceClues: Array<{ projectId?: string }>
    }
    expect(mappedTriage.existingCloses[0].projectId).toBeNull()
    expect(mappedTriage.workspaceClues[0].projectId).toBe('prop-9')

    const closeTx = {
      items: [
        { id: 'tx-1', allocation: { version: 1, revision: 1, lines: [{ amountCents: 100, treatment: 'rent_income', workspaceId: 'prop-1' }] } },
        { id: 'tx-2', allocation: null },
      ],
    }
    const mappedTx = withProjectOutput('list_close_transactions', closeTx) as {
      items: Array<{ allocation: { lines: Array<{ projectId?: string }> } | null }>
    }
    expect(mappedTx.items[0].allocation?.lines[0].projectId).toBe('prop-1')
    expect(mappedTx.items[1].allocation).toBeNull()
    expect(mappedTx.items[1]).toBe(closeTx.items[1])
  })

  it('maps the singular attribution target and allocation proposed/delta totals', () => {
    const attribution = {
      year: 2026, suggestionCount: 1, exceptionCount: 0, nextOffset: null,
      suggestions: [{ transactionId: 'tx-1', targetWorkspaceId: 'prop-1', confidence: 'HIGH', evidence: [], amount: '1.00', currency: 'EUR' }],
      exceptions: [],
    }
    const mappedAttribution = withProjectOutput('suggest_property_attribution', attribution) as {
      suggestions: Array<{ targetProjectId?: string }>
    }
    expect(mappedAttribution.suggestions[0].targetProjectId).toBe('prop-1')

    const preview = {
      transactionId: 'tx-1', currency: 'USD', sourceAmountCents: 100, revision: 1,
      validation: { ok: true, differenceCents: 0, errors: [] },
      proposed: allocationEffects, delta: allocationEffects,
    }
    const mappedPreview = withProjectOutput('preview_allocation', preview) as {
      proposed: { propertyTotals: Array<{ projectId?: string }> }
      delta: { propertyTotals: Array<{ projectId?: string }> }
    }
    expect(mappedPreview.proposed.propertyTotals[0].projectId).toBe('prop-1')
    expect(mappedPreview.delta.propertyTotals[0].projectId).toBe('prop-1')
  })

  it('mirrors live allocation results and close split lines without changing the source', () => {
    const lines = [{ workspaceId: 'prop-1' }, { workspaceId: null }]
    const expected = [{ projectId: 'prop-1' }, { projectId: null }]
    expect(withProjectOutput('apply_allocation', { lines })).toMatchObject({ lines: expected })
    expect(withProjectOutput('list_close_transactions', { items: [{ splits: lines }] }))
      .toMatchObject({ items: [{ splits: expected }] })
    expect(lines[0]).not.toHaveProperty('projectId')
  })

  it('supports the derived alias pair at declared sites only', () => {
    const input = { ...escrowPayload, derivedWorkspaceId: 'prop-7' }
    const result = asRecord(withProjectOutput('get_escrow_rollforward', input))
    expect(result.derivedWorkspaceId).toBe('prop-7')
    expect(result.derivedProjectId).toBe('prop-7')
    // Tools without declared sites never gain derived keys.
    const other = { derivedWorkspaceId: 'prop-7' }
    expect(withProjectOutput('list_projects', other)).toBe(other)
  })

  it('never descends into opaque unknown payloads, receipts, or snapshots', () => {
    const reviewPayload = {
      id: 'rev-1',
      queue: { groups: [{ workspaceId: 'prop-1' }], exceptions: [], personal: [], alreadyCategorized: [], undecided: [], total: 1, truncated: false, warning: null },
      receipts: [{ id: 'rc-1', beforeState: { workspaceId: 'prop-1' }, afterState: { workspaceId: 'prop-2' } }],
    }
    expect(withProjectOutput('get_review', reviewPayload)).toBe(reviewPayload)

    const statementsPayload = {
      setId: 'set-1', scope: { accountIds: ['a1'], personalWorkspaceIds: ['personal-1'] },
      incomeStatement: { workspaceId: 'prop-1' }, balanceSheet: {},
    }
    expect(withProjectOutput('preview_financial_statements', statementsPayload)).toBe(statementsPayload)

    const snapshotPayload = { items: [{ id: 'snap-1', contentHash: 'workspaceId-prop-1' }], nextPage: null }
    expect(withProjectOutput('list_close_snapshots', snapshotPayload)).toBe(snapshotPayload)
  })

  it('preserves non-plain leaf values by reference', () => {
    const stamp = new Date('2026-01-01T00:00:00.000Z')
    const input = { ...escrowPayload, observedAt: stamp }
    const result = asRecord(withProjectOutput('get_escrow_rollforward', input))
    expect(result.observedAt).toBe(stamp)
    expect(result.projectId).toBe('prop-1')
  })
})

describe('output schemas retain both project key pairs', () => {
  it('declares canonical JSON Schema properties beside every legacy key', () => {
    const pairs: Array<[string, string]> = [
      ['"workspaceId"', '"projectId"'],
      ['"personalWorkspaceIds"', '"personalProjectIds"'],
      ['"targetWorkspaceIds"', '"targetProjectIds"'],
      ['"targetWorkspaceId"', '"targetProjectId"'],
    ]
    for (const [toolName, schema] of Object.entries(toolOutputs)) {
      const json = JSON.stringify(z.toJSONSchema(schema, { io: 'output' }))
      for (const [legacy, canonical] of pairs) {
        if (json.includes(legacy)) {
          expect(json.includes(canonical), `${toolName} declares ${legacy} without ${canonical}`).toBe(true)
        }
      }
    }
  })

  it('emits canonical keys in strict JSON Schema output with additionalProperties false', () => {
    for (const toolName of ['preview_bulk_allocation', 'propose_bulk_allocation', 'get_deposit_rollforward']) {
      const json = outputJson(toolName)
      expect(json).toContain('"projectId"')
      expect(json).toContain('"additionalProperties":false')
    }
    expect(outputJson('list_financial_statement_sets')).toContain('"personalProjectIds"')
    expect(outputJson('preview_overhead_proration')).toContain('"targetProjectIds"')
    expect(outputJson('suggest_property_attribution')).toContain('"targetProjectId"')
    expect(LOOPBACK).toBe('http://127.0.0.1/_test')
  })

  it.each([
    ['get_escrow_rollforward', escrowPayload],
    ['create_fixed_asset', fixedAsset],
    ['create_mileage_trip', mileageTrip],
    ['update_tax_close', { ...closeSummaryRow, addedAccountIds: [], removedAccountIds: [], seededPeriods: 0, removedPeriods: 0 }],
    ['get_close_status', closeStatusPayload],
    ['preview_tax_close', previewTaxClosePayload],
    ['preview_bulk_allocation', bulkPreviewPayload],
    ['propose_bulk_allocation', allocationReceiptPayload],
  ])('validates enriched %s output retaining both keys', (toolName, payload) => {
    const schema = outputSchema(toolName)
    expect(schema.safeParse(payload).success).toBe(true)
    const enriched = withProjectOutput(toolName, payload)
    const parsed = schema.parse(enriched) as Record<string, unknown>
    expect(JSON.stringify(parsed)).toContain('"projectId"')
    const topWorkspaceId = (payload as { workspaceId?: string }).workspaceId
    if (topWorkspaceId !== undefined) {
      expect(parsed).toMatchObject({ workspaceId: topWorkspaceId, projectId: topWorkspaceId })
    }
  })

  it('validates numerics, pages, and nested statement shapes after enrichment', () => {
    const enrichedStatus = withProjectOutput('get_close_status', closeStatusPayload)
    expect(outputSchema('get_close_status').parse(enrichedStatus)).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })

    const page = { items: [fixedAsset], nextPage: null }
    const parsedPage = outputSchema('list_fixed_assets').parse(withProjectOutput('list_fixed_assets', page)) as {
      items: Array<{ workspaceId: string; projectId?: string }>
    }
    expect(parsedPage.items[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })

    const assetPreview = { asset: fixedAsset, schedule: {
      assetClass: 'RENTAL', method: 'DB200', convention: 'HALF_YEAR', recoveryMonths: 60,
      costBasisCents: 100_000, section179Cents: 0, bonusPct: 0, bonusCents: 0, depreciableBasisCents: 100_000,
      priorCarryoverCents: 0, rows: [],
      totalScheduledCents: 0, disclaimer: 'test',
    }, midQuarter: { required: false, code: null, taxYear: 2025, totalNonRealBasisCents: 0, q4BasisCents: 0 } }
    const parsedAsset = outputSchema('preview_depreciation_schedule').parse(
      withProjectOutput('preview_depreciation_schedule', assetPreview),
    ) as { asset: { workspaceId: string; projectId?: string } }
    expect(parsedAsset.asset).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })

    const mileage = {
      totalCents: 700, tripCount: 1,
      periods: [{ workspaceId: 'prop-1', rateFrom: '2025-01-01', rateTo: '2025-12-31', rateTenthCents: 700, effectiveMilesHundredths: 1000, deductionCents: 700, tripCount: 1 }],
    }
    const parsedMileage = outputSchema('summarize_mileage').parse(
      withProjectOutput('summarize_mileage', mileage),
    ) as { periods: Array<{ workspaceId: string; projectId?: string }> }
    expect(parsedMileage.periods[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })

    const setsPage = {
      items: [{
        id: 'set-1', entityName: 'E', basis: 'CASH', fiscalYear: 2025, asOfDate: '2025-12-31',
        currency: 'USD', accountIds: ['a1'], personalWorkspaceIds: ['personal-1'], comparatives: [],
        includeDepreciation: true, status: 'DRAFT', latestRevision: null, updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      nextPage: null,
    }
    const parsedSets = outputSchema('list_financial_statement_sets').parse(
      withProjectOutput('list_financial_statement_sets', setsPage),
    ) as { items: Array<{ personalWorkspaceIds: string[]; personalProjectIds?: string[] }> }
    expect(parsedSets.items[0].personalProjectIds).toEqual(['personal-1'])

    const schedule = { closeId: 'close-1', taxYear: 2025, scheduleE: { disclaimer: 't', properties: [propertyScheduleE], sharedOverhead: null } }
    const parsedSchedule = outputSchema('preview_schedule_e').parse(
      withProjectOutput('preview_schedule_e', schedule),
    ) as { scheduleE: { properties: Array<{ workspaceId: string; projectId?: string }> } }
    expect(parsedSchedule.scheduleE.properties[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
  })

  it('validates split state, change-set review, triage, and close transactions', () => {
    const splits = {
      transactionId: 'tx-1', splitRevision: 1, currency: 'USD', amount: '100.00',
      splits: [{ id: 'sp-1', lineId: 'tx-1:sp-1', amount: '100.00', categoryId: null, workspaceId: 'prop-1', debtId: null, sortOrder: 0, notes: null }],
    }
    const parsedSplits = outputSchema('get_transaction_splits').parse(
      withProjectOutput('get_transaction_splits', splits),
    ) as { splits: Array<{ workspaceId: string; projectId?: string }> }
    expect(parsedSplits.splits[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })

    const values = { categoryId: null, legacyCategory: null, workspaceId: 'prop-1', categoryName: null, projectName: null }
    const summary = {
      id: 'cs-1', status: 'pending', selectedCount: 1, changedCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-02T00:00:00.000Z',
      resolvedAt: null, reviewPath: '/_test/review',
    }
    const review = {
      summary, reviewVersion: 'v1', isStale: false,
      rows: [{
        id: 'r1', accountId: 'a1', accountName: 'Checking', currency: 'USD',
        date: '2026-01-01T00:00:00.000Z', amount: '100.00',
        before: values, after: values, fingerprint: 'fp-1',
      }],
    }
    const parsedReview = outputSchema('get_transaction_change_set_review').parse(
      withProjectOutput('get_transaction_change_set_review', review),
    ) as { rows: Array<{ before: { projectId?: string }; fingerprint: string }> }
    expect(parsedReview.rows[0].before.projectId).toBe('prop-1')
    expect(parsedReview.rows[0].fingerprint).toBe('fp-1')

    const triage = {
      taxYear: 2025, active: [], lowActivity: [], zeroActivity: [], recommendedAccountIds: [],
      existingCloses: [{
        closeId: 'c1', status: 'DRAFT', workspaceId: 'prop-1', filingOwner: null, accountCount: 1,
        includedLowActivityAccountIds: [], includedZeroActivityAccountIds: [], potentialPrunablePeriods: 0,
      }],
      workspaceClues: [{ workspaceId: 'prop-1', name: 'P1', code: 'X', ledgerRows: 1 }],
    }
    const parsedTriage = outputSchema('triage_tax_close_scope').parse(
      withProjectOutput('triage_tax_close_scope', triage),
    ) as { existingCloses: Array<{ projectId?: string }>; workspaceClues: Array<{ projectId?: string }> }
    expect(parsedTriage.existingCloses[0].projectId).toBe('prop-1')
    expect(parsedTriage.workspaceClues[0].projectId).toBe('prop-1')

    const closeTx = {
      items: [{
        id: 'tx-1', accountId: 'a1', accountName: 'Checking', date: '2025-01-05',
        amountCents: 10_000, description: 'Rent', currency: 'USD',
        allocation: { version: 1, revision: 1, lines: [{ amountCents: 10_000, treatment: 'rent_income', workspaceId: 'prop-1' }] },
      }],
      count: 1, totalCount: 1, limit: 50, offset: 0, nextOffset: null, truncated: false,
    }
    const parsedTx = outputSchema('list_close_transactions').parse(
      withProjectOutput('list_close_transactions', closeTx),
    ) as { items: Array<{ allocation: { lines: Array<{ projectId?: string }> } }> }
    expect(parsedTx.items[0].allocation.lines[0].projectId).toBe('prop-1')
  })

  it('validates allocation previews, proration, deposits, debts, and balance items', () => {
    const preview = {
      transactionId: 'tx-1', currency: 'USD', sourceAmountCents: 100, revision: 1,
      validation: { ok: true, differenceCents: 0, errors: [] },
      proposed: allocationEffects, delta: allocationEffects,
    }
    const parsedPreview = outputSchema('preview_allocation').parse(
      withProjectOutput('preview_allocation', preview),
    ) as { proposed: { propertyTotals: Array<{ projectId?: string }> } }
    expect(parsedPreview.proposed.propertyTotals[0].projectId).toBe('prop-1')

    const proration = {
      closeId: 'close-1',
      policy: { method: 'EQUAL', targetWorkspaceIds: ['prop-1'], customWeights: null },
      result: {
        method: 'EQUAL', timeWeighted: false, includeLand: false,
        weights: [{ workspaceId: 'prop-1', weight: '365', daysOwned: 365 }],
        allocations: [{ workspaceId: 'prop-1', lineCode: 'LINE_14_REPAIRS', description: null, amountCents: 100 }],
        pool: [], warnings: [],
      },
      error: null,
    }
    const parsedProration = outputSchema('preview_overhead_proration').parse(
      withProjectOutput('preview_overhead_proration', proration),
    ) as {
      policy: { targetProjectIds?: string[] }
      result: { weights: Array<{ projectId?: string }>; allocations: Array<{ projectId?: string }> } | null
    }
    expect(parsedProration.policy.targetProjectIds).toEqual(['prop-1'])
    expect(parsedProration.result?.weights[0].projectId).toBe('prop-1')
    expect(parsedProration.result?.allocations[0].projectId).toBe('prop-1')

    const deposit = {
      leaseId: 'lease-1', workspaceId: 'prop-1', year: 2025, currency: 'USD', source: 'events',
      openingBalance: '0.00', closingBalance: '0.00',
      activity: {
        OPENING_BALANCE: '0.00', HELD: '0.00', RETURNED: '0.00', RETAINED_AS_INCOME: '0.00',
        APPLIED_TO_RENT: '0.00', TRANSFERRED_IN: '0.00', TRANSFERRED_OUT: '0.00',
      },
      eventCount: 0, warnings: [],
    }
    const parsedDeposit = outputSchema('get_deposit_rollforward').parse(
      withProjectOutput('get_deposit_rollforward', deposit),
    ) as { workspaceId: string; projectId?: string }
    expect(parsedDeposit).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })

    const debt = {
      id: 'd1', creditor: 'Bank', kind: 'MORTGAGE', workspaceId: 'prop-1', currency: 'USD',
      originalAmount: null, originationDate: null, interestRatePct: null, monthlyPayment: null,
      maturityDate: null, collateral: null, status: 'CURRENT', toBeRefinanced: false, balances: [],
    }
    const parsedDebt = outputSchema('create_debt').parse(withProjectOutput('create_debt', debt)) as {
      workspaceId: string; projectId?: string
    }
    expect(parsedDebt).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })

    const item = { id: 'i1', workspaceId: null, kind: 'FIXED_ASSET_COST', label: 'Roof', date: '2025-01-15', amount: '100.00', evidence: null }
    const parsedItem = outputSchema('create_balance_item').parse(
      withProjectOutput('create_balance_item', item),
    ) as { workspaceId: string | null; projectId?: string | null }
    expect(parsedItem).toMatchObject({ workspaceId: null, projectId: null })
  })

  it('validates bulk allocation batch review including summary groups', () => {
    const review = {
      summary: allocationReceiptPayload, reviewVersion: 'v1', isStale: false,
      groups: bulkPreviewPayload.groups,
      exceptions: [],
    }
    const parsed = outputSchema('get_bulk_allocation_batch').parse(
      withProjectOutput('get_bulk_allocation_batch', review),
    ) as {
      summary: { groups: Array<{ projectId?: string }> }
      groups: Array<{ projectId?: string }>
    }
    expect(parsed.groups[0].projectId).toBe('prop-1')
    expect(parsed.summary.groups[0].projectId).toBe('prop-1')
  })

  it('keeps strict schemas strict after enrichment', () => {
    const enriched = withProjectOutput('preview_bulk_allocation', bulkPreviewPayload)
    expect(outputSchema('preview_bulk_allocation').safeParse(enriched).success).toBe(true)
    const withBogus = { ...(enriched as Record<string, unknown>), bogus: 1 }
    expect(outputSchema('preview_bulk_allocation').safeParse(withBogus).success).toBe(false)
    const bogusCandidate = {
      ...(enriched as { candidates: Array<Record<string, unknown>> }),
      candidates: [{ ...(enriched as { candidates: Array<Record<string, unknown>> }).candidates[0], bogus: 1 }],
    }
    expect(outputSchema('preview_bulk_allocation').safeParse(bogusCandidate).success).toBe(false)
  })
})
