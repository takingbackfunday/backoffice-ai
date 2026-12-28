import { describe, expect, it } from 'vitest'
import type { Prisma } from '@/generated/prisma/client'
import { buildDuplicateHash } from '@/lib/dedup'
import { captureSourceFile, type CaptureInput, type CaptureRow } from './capture'

interface FakeTransaction {
  id: string
  accountId: string
  duplicateHash: string
  importBatchId: string | null
}

function fakeTx(transactions: FakeTransaction[] = []) {
  const calls = {
    transactionFindMany: [] as { where: { accountId: string; duplicateHash: { in: string[] } } }[],
    batchCreates: [] as Record<string, unknown>[],
    lineCreateManys: [] as Record<string, unknown>[][],
  }
  const tx = {
    transaction: {
      findMany: async (args: { where: { accountId: string; duplicateHash: { in: string[] } } }) => {
        calls.transactionFindMany.push(args)
        return transactions.filter(t =>
          t.accountId === args.where.accountId && args.where.duplicateHash.in.includes(t.duplicateHash))
      },
    },
    sourceStatementBatch: {
      create: async (args: { data: Record<string, unknown> }) => {
        calls.batchCreates.push(args.data)
        return { id: 'batch-created' }
      },
    },
    sourceStatementLine: {
      createMany: async (args: { data: Record<string, unknown>[] }) => {
        calls.lineCreateManys.push(args.data)
        return { count: args.data.length }
      },
    },
  } as unknown as Prisma.TransactionClient
  return { tx, calls }
}

// Real dedup hashes on true facts, as the import pipeline computes them.
const H = (occurrence = 0, amount = -12.5, description = 'Coffee Shop', date = '2026-12-05') =>
  buildDuplicateHash({ accountId: 'acct-1', date, amount: String(amount), description, occurrence })
const HC0 = H(0)
const HC1 = H(1)
const HC2 = H(2)
const HR0 = H(0, 20, 'Refund')

const txRow = (id: string, duplicateHash: string, importBatchId: string | null, accountId = 'acct-1'): FakeTransaction =>
  ({ id, accountId, duplicateHash, importBatchId })

function row(overrides: Partial<CaptureRow> = {}): CaptureRow {
  return {
    date: '2026-12-05', amount: -12.5, description: 'Coffee Shop',
    duplicateHash: HC0, occurrence: 0, decision: 'inserted', allocatedHash: HC0,
    ...overrides,
  }
}

function input(
  rows: CaptureRow[],
  extractionOverrides: Partial<CaptureInput['extraction']> = {},
  topOverrides: Partial<CaptureInput> = {},
): CaptureInput {
  const unreadable = extractionOverrides.unreadableCount ?? 0
  return {
    accountId: 'acct-1', currency: 'USD', deliveryId: 'delivery-1', fileIndex: 0, fileCount: 1,
    requestDigest: 'request-digest', evidenceDigest: 'evidence-digest', parserVersion: 'csv-v1',
    importBatchId: 'import-1',
    extraction: {
      inputCount: rows.length + (typeof unreadable === 'number' ? unreadable : 0),
      unreadableCount: 0, extractionVerified: true, ordinals: rows.map((_, i) => i),
      declaredPeriodStart: '2026-12-01', declaredPeriodEnd: '2026-12-31',
      declaredOpeningBalance: 100, declaredClosingBalance: 87.5,
      declaredCredits: null, declaredDebits: null, declaredCurrency: null,
      ...extractionOverrides,
    },
    rows,
    ...topOverrides,
  }
}

const insertedTx = txRow('tx-inserted', HC0, 'import-1')
const existingTx = txRow('tx-existing', HR0, 'import-0')

describe('captureSourceFile — normal branch', () => {
  it('captures inserted + matched rows with COMPLETE derived completeness', async () => {
    const { tx, calls } = fakeTx([insertedTx, existingTx])
    const batchId = await captureSourceFile(tx, input([
      row(),
      row({ duplicateHash: HR0, decision: 'duplicate', allocatedHash: undefined, amount: 20, description: 'Refund' }),
    ]))
    expect(batchId).toBe('batch-created')
    expect(calls.batchCreates[0]).toMatchObject({
      accountId: 'acct-1', deliveryId: 'delivery-1', fileIndex: 0, fileCount: 1, parserVersion: 'csv-v1',
      inputCount: 2, basis: 'DECLARED_PERIOD', completeness: 'COMPLETE', currency: 'USD', currencyBasis: 'ACCOUNT',
      hasDeclaredOpeningBalance: true, declaredOpeningBalance: '100.00',
      hasDeclaredClosingBalance: true, declaredClosingBalance: '87.50',
      hasDeclaredCredits: false, declaredCredits: null,
      insertedCount: 1, matchedExistingCount: 1, sourceOnlyCount: 0, excludedCount: 0,
      lockedCount: 0, unreadableCount: 0, rejectedCount: 0, ambiguousCount: 0,
      importBatchId: 'import-1', supersedesBatchId: null, reasonCode: null,
    })
    expect(calls.lineCreateManys[0]).toEqual([
      expect.objectContaining({
        batchId: 'batch-created', accountId: 'acct-1', sourceOrdinal: 0, amount: '-12.50',
        currency: 'USD', descriptionOriginal: 'Coffee Shop', bankHash: HC0, occurrence: 0,
        transactionId: 'tx-inserted', outcome: 'INSERTED',
      }),
      expect.objectContaining({
        sourceOrdinal: 1, amount: '20.00', bankHash: HR0, transactionId: 'tx-existing', outcome: 'MATCHED_EXISTING',
      }),
    ])
    expect(calls.transactionFindMany).toHaveLength(1)
    expect(calls.transactionFindMany[0]?.where.accountId).toBe('acct-1')
    expect(calls.transactionFindMany[0]?.where.duplicateHash.in).toEqual(expect.arrayContaining([HC0, HR0]))
    expect(calls.transactionFindMany[0]?.where.duplicateHash.in).toHaveLength(2)
  })

  it('stores no filename or raw row data anywhere', async () => {
    const { tx, calls } = fakeTx([insertedTx])
    await captureSourceFile(tx, input([row()]))
    const keys = [
      ...Object.keys(calls.batchCreates[0] ?? {}),
      ...Object.keys(calls.lineCreateManys[0]?.[0] ?? {}),
    ]
    expect(keys.some(k => k.toLowerCase().includes('filename') || k.toLowerCase().includes('raw'))).toBe(false)
    expect(Object.keys(calls.lineCreateManys[0]?.[0] ?? {}).sort()).toEqual([
      'accountId', 'amount', 'bankHash', 'batchId', 'currency', 'date', 'descriptionOriginal',
      'occurrence', 'outcome', 'reasonCode', 'sourceOrdinal', 'transactionId',
    ])
  })

  it('links inserted rows by allocated hash but stores the original hash/occurrence', async () => {
    const { tx, calls } = fakeTx([txRow('tx-new', HC0, 'import-1')])
    await captureSourceFile(tx, input([
      row({ duplicateHash: HC1, occurrence: 1, allocatedHash: HC0 }),
    ]))
    expect(calls.lineCreateManys[0]?.[0]).toMatchObject({
      bankHash: HC1, occurrence: 1, transactionId: 'tx-new', outcome: 'INSERTED',
    })
  })

  it('throws on inserted shortfall and writes nothing', async () => {
    const { tx, calls } = fakeTx([])
    await expect(captureSourceFile(tx, input([row()]))).rejects.toThrow(/INSERTED_SHORTFALL/)
    expect(calls.batchCreates).toHaveLength(0)
    expect(calls.lineCreateManys).toHaveLength(0)
  })

  it('throws when the allocated transaction belongs to another importBatch or account', async () => {
    const wrongBatch = fakeTx([txRow('tx-x', HC0, 'import-other')])
    await expect(captureSourceFile(wrongBatch.tx, input([row()]))).rejects.toThrow(/INSERTED_SHORTFALL/)
    const foreign = fakeTx([txRow('tx-y', HC0, 'import-1', 'acct-2')])
    await expect(captureSourceFile(foreign.tx, input([row()]))).rejects.toThrow(/INSERTED_SHORTFALL/)
    expect(wrongBatch.calls.batchCreates).toHaveLength(0)
  })

  it('throws when an inserted row lacks allocatedHash or importBatchId', async () => {
    const noAlloc = fakeTx([insertedTx])
    await expect(captureSourceFile(noAlloc.tx, input([row({ allocatedHash: undefined })])))
      .rejects.toThrow(/INSERTED_ALLOCATED_HASH/)
    const noBatch = fakeTx([insertedTx])
    await expect(captureSourceFile(noBatch.tx, input([row()], {}, { importBatchId: null })))
      .rejects.toThrow(/INSERTED_WITHOUT_IMPORT_BATCH/)
  })

  it('resolves duplicates by exact hash only, including moved originals', async () => {
    const { tx, calls } = fakeTx([txRow('tx-moved', HC0, 'import-0')])
    await captureSourceFile(tx, input([
      row({ decision: 'duplicate', allocatedHash: undefined, amount: -99.99 }),
    ], {}, { importBatchId: null }))
    expect(calls.lineCreateManys[0]?.[0]).toMatchObject({ transactionId: 'tx-moved', outcome: 'MATCHED_EXISTING' })
    expect(Object.keys(calls.transactionFindMany[0]?.where ?? {})).toEqual(['accountId', 'duplicateHash'])
  })

  it('occurrence hole: binds the sole unmatched duplicate to the sole other old hash in its group', async () => {
    // Occurrence 1 survived in the ledger; occurrence 0's slot was reallocated
    // to this import's inserted row. The duplicate (occ 0) cannot exact-match
    // a new insert, but by elimination within the group it is the occurrence-1
    // survivor — exactly one unmatched duplicate, exactly one other old hash.
    const { tx, calls } = fakeTx([txRow('tx-survivor', HC1, 'import-0'), txRow('tx-fresh', HC0, 'import-1')])
    await captureSourceFile(tx, input([
      row({ duplicateHash: HC0, occurrence: 0, decision: 'duplicate', allocatedHash: undefined }),
      row({ duplicateHash: HC1, occurrence: 1, allocatedHash: HC0 }),
    ]))
    expect(calls.lineCreateManys[0]).toEqual([
      expect.objectContaining({ outcome: 'MATCHED_EXISTING', transactionId: 'tx-survivor', bankHash: HC0, occurrence: 0 }),
      expect.objectContaining({ outcome: 'INSERTED', transactionId: 'tx-fresh', bankHash: HC1, occurrence: 1 }),
    ])
    expect(calls.batchCreates[0]).toMatchObject({
      insertedCount: 1, matchedExistingCount: 1, ambiguousCount: 0, completeness: 'COMPLETE',
    })
  })

  it('occurrence hole stays ambiguous when the survivor is already claimed by its exact duplicate', async () => {
    const { tx, calls } = fakeTx([txRow('tx-occ1', HC1, 'import-0')])
    await captureSourceFile(tx, input([
      row({ duplicateHash: HC0, occurrence: 0, decision: 'duplicate', allocatedHash: undefined }),
      row({ duplicateHash: HC1, occurrence: 1, decision: 'duplicate', allocatedHash: undefined }),
    ], {}, { importBatchId: null }))
    expect(calls.lineCreateManys[0]).toEqual([
      expect.objectContaining({ outcome: 'AMBIGUOUS_PENDING', transactionId: null, bankHash: HC0, occurrence: 0 }),
      expect.objectContaining({ outcome: 'MATCHED_EXISTING', transactionId: 'tx-occ1', bankHash: HC1, occurrence: 1 }),
    ])
    expect(calls.batchCreates[0]).toMatchObject({ matchedExistingCount: 1, ambiguousCount: 1, completeness: 'INCOMPLETE' })
  })

  it('occurrence hole never guesses with two unmatched duplicates or two candidate hashes', async () => {
    const twoUnmatched = fakeTx([txRow('tx-occ2', HC2, 'import-0')])
    await captureSourceFile(twoUnmatched.tx, input([
      row({ duplicateHash: HC0, occurrence: 0, decision: 'duplicate', allocatedHash: undefined }),
      row({ duplicateHash: HC1, occurrence: 1, decision: 'duplicate', allocatedHash: undefined }),
      row({ duplicateHash: HC2, occurrence: 2, decision: 'excluded', allocatedHash: undefined }),
    ], {}, { importBatchId: null }))
    expect(twoUnmatched.calls.lineCreateManys[0]?.map(l => l.outcome)).toEqual([
      'AMBIGUOUS_PENDING', 'AMBIGUOUS_PENDING', 'EXCLUDED_OWNER',
    ])

    const twoCandidates = fakeTx([
      txRow('tx-new', HC0, 'import-1'), txRow('tx-o1', HC1, 'import-0'), txRow('tx-o2', HC2, 'import-0'),
    ])
    await captureSourceFile(twoCandidates.tx, input([
      row({ duplicateHash: HC0, occurrence: 0, decision: 'duplicate', allocatedHash: undefined }),
      row({ duplicateHash: HC1, occurrence: 1, decision: 'excluded', allocatedHash: undefined }),
      row({ duplicateHash: HC2, occurrence: 2, decision: 'excluded', allocatedHash: undefined }),
    ]))
    expect(twoCandidates.calls.lineCreateManys[0]?.[0]).toMatchObject({ outcome: 'AMBIGUOUS_PENDING', transactionId: null })
    expect(twoCandidates.calls.batchCreates[0]).toMatchObject({ ambiguousCount: 1, matchedExistingCount: 0 })
  })

  it('never binds a same-import insert as a replay when no other old hash exists', async () => {
    const { tx, calls } = fakeTx([txRow('tx-fresh', HC0, 'import-1')])
    await captureSourceFile(tx, input([
      row({ decision: 'duplicate', allocatedHash: undefined }),
    ]))
    expect(calls.lineCreateManys[0]?.[0]).toMatchObject({ outcome: 'AMBIGUOUS_PENDING', transactionId: null })
    expect(calls.batchCreates[0]).toMatchObject({ matchedExistingCount: 0, ambiguousCount: 1, completeness: 'INCOMPLETE' })
  })

  it('never guesses merely by same amount or same description across fact groups', async () => {
    const { tx, calls } = fakeTx([
      txRow('tx-other-desc', H(0, -12.5, 'Other Shop'), 'import-0'),
      txRow('tx-other-amount', H(0, 99, 'Coffee Shop'), 'import-0'),
      txRow('tx-other-date', H(0, -12.5, 'Coffee Shop', '2026-12-06'), 'import-0'),
    ])
    await captureSourceFile(tx, input([
      row({ decision: 'duplicate', allocatedHash: undefined }),
    ], {}, { importBatchId: null }))
    expect(calls.lineCreateManys[0]?.[0]).toMatchObject({ outcome: 'AMBIGUOUS_PENDING', transactionId: null })
  })

  it('binds a transaction id at most once across duplicate rows', async () => {
    const { tx, calls } = fakeTx([txRow('tx-existing', HC0, 'import-0')])
    await captureSourceFile(tx, input([
      row({ decision: 'duplicate', allocatedHash: undefined }),
      row({ occurrence: 9, decision: 'duplicate', allocatedHash: undefined }),
    ], {}, { importBatchId: null }))
    const lines = calls.lineCreateManys[0] ?? []
    expect(lines[0]).toMatchObject({ outcome: 'MATCHED_EXISTING', transactionId: 'tx-existing' })
    expect(lines[1]).toMatchObject({ outcome: 'AMBIGUOUS_PENDING', transactionId: null })
  })

  it('keeps excluded rows unlinked even when their hash exists', async () => {
    const { tx, calls } = fakeTx([existingTx])
    await captureSourceFile(tx, input([
      row({ duplicateHash: HR0, decision: 'excluded', allocatedHash: undefined, amount: 20, description: 'Refund' }),
    ], {}, { importBatchId: null }))
    expect(calls.lineCreateManys[0]?.[0]).toMatchObject({ outcome: 'EXCLUDED_OWNER', transactionId: null })
    expect(calls.batchCreates[0]).toMatchObject({ excludedCount: 1, completeness: 'INCOMPLETE' })
  })

  it('locked rows are count-only: no line, and >2dp amounts are never validated or persisted', async () => {
    const { tx, calls } = fakeTx([insertedTx])
    await captureSourceFile(tx, input([
      row({ decision: 'locked', allocatedHash: undefined, amount: 1.005, duplicateHash: 'hash-locked' }),
      row(),
    ]))
    expect(calls.lineCreateManys[0]).toHaveLength(1)
    expect(calls.lineCreateManys[0]?.[0]).toMatchObject({ sourceOrdinal: 1, outcome: 'INSERTED', amount: '-12.50' })
    expect(calls.batchCreates[0]).toMatchObject({ lockedCount: 1, insertedCount: 1, completeness: 'INCOMPLETE' })
  })

  it('accounts omitted unreadable inputs without writing lines for them', async () => {
    const { tx, calls } = fakeTx([insertedTx])
    await captureSourceFile(tx, input([row()], { unreadableCount: 1, inputCount: 2 }))
    expect(calls.batchCreates[0]).toMatchObject({ unreadableCount: 1, rejectedCount: 0, completeness: 'INCOMPLETE' })
  })

  it('stores an omitted unreadable count as null and never COMPLETE', async () => {
    const { tx, calls } = fakeTx([insertedTx])
    await captureSourceFile(tx, input([row()], { unreadableCount: null }))
    expect(calls.batchCreates[0]).toMatchObject({ unreadableCount: null, rejectedCount: null, completeness: 'UNKNOWN' })
  })

  it('unverified extraction is UNKNOWN even with clean counts', async () => {
    const { tx, calls } = fakeTx([insertedTx])
    await captureSourceFile(tx, input([row()], { extractionVerified: false }))
    expect(calls.batchCreates[0]).toMatchObject({ unreadableCount: null, rejectedCount: null, completeness: 'UNKNOWN' })
  })

  it('inconsistent accounting (rows + unreadable > input) is UNKNOWN, never a pass', async () => {
    const { tx, calls } = fakeTx([insertedTx])
    await captureSourceFile(tx, input([row()], { unreadableCount: 1, inputCount: 1 }))
    expect(calls.batchCreates[0]).toMatchObject({ rejectedCount: null, completeness: 'UNKNOWN' })
  })

  it('rows outside the declared period cannot pass', async () => {
    const { tx, calls } = fakeTx([insertedTx])
    await captureSourceFile(tx, input([row({ date: '2027-01-05' })]))
    expect(calls.batchCreates[0]).toMatchObject({ completeness: 'UNKNOWN', basis: 'DECLARED_PERIOD' })
  })

  it('a one-sided declared period can never be COMPLETE', async () => {
    const startOnly = fakeTx([insertedTx])
    await captureSourceFile(startOnly.tx, input([row()], { declaredPeriodEnd: null }))
    expect(startOnly.calls.batchCreates[0]).toMatchObject({ completeness: 'UNKNOWN', basis: 'OBSERVED_SPAN' })

    const endOnly = fakeTx([insertedTx])
    await captureSourceFile(endOnly.tx, input([row()], { declaredPeriodStart: null }))
    expect(endOnly.calls.batchCreates[0]).toMatchObject({ completeness: 'UNKNOWN', basis: 'OBSERVED_SPAN' })
  })

  it('rejects a declared-currency conflict and stores a match as DECLARED basis', async () => {
    const conflict = fakeTx([insertedTx])
    await expect(captureSourceFile(conflict.tx, input([row()], { declaredCurrency: 'EUR' })))
      .rejects.toThrow(/DECLARED_CURRENCY_CONFLICT/)
    expect(conflict.calls.batchCreates).toHaveLength(0)

    const matching = fakeTx([insertedTx])
    await captureSourceFile(matching.tx, input([row()], { declaredCurrency: 'USD' }))
    expect(matching.calls.batchCreates[0]).toMatchObject({ currency: 'USD', currencyBasis: 'DECLARED', completeness: 'COMPLETE' })
  })

  it('throws on unsupported precision in persisted row and declared amounts', async () => {
    const rowPrecision = fakeTx([insertedTx])
    await expect(captureSourceFile(rowPrecision.tx, input([row({ amount: 1.005 })])))
      .rejects.toThrow(/ROW_AMOUNT_PRECISION/)
    expect(rowPrecision.calls.batchCreates).toHaveLength(0)

    const declaredPrecision = fakeTx([insertedTx])
    await expect(captureSourceFile(declaredPrecision.tx, input([row()], { declaredCredits: 2.675 })))
      .rejects.toThrow(/DECLARED_CREDITS_PRECISION/)
  })

  it('throws on out-of-range amounts, invalid dates and malformed ordinals', async () => {
    await expect(captureSourceFile(fakeTx([]).tx, input([row({ amount: 1_000_000_000_000 })])))
      .rejects.toThrow(/ROW_AMOUNT_PRECISION/)
    await expect(captureSourceFile(fakeTx([]).tx, input([row({ date: '2026-02-30' })])))
      .rejects.toThrow(/ROW_DATE/)
    await expect(captureSourceFile(fakeTx([]).tx, input([row()], { ordinals: [] })))
      .rejects.toThrow(/ORDINALS_LENGTH/)
    await expect(captureSourceFile(fakeTx([]).tx, input(
      [row(), row({ duplicateHash: HC1, occurrence: 1, allocatedHash: HC1 })], { ordinals: [0, 0] },
    ))).rejects.toThrow(/ORDINALS/)
  })

  it('forbids allocatedHash on non-inserted rows and source_only outside replacement', async () => {
    await expect(captureSourceFile(fakeTx([]).tx, input([
      row({ decision: 'excluded' }),
    ], {}, { importBatchId: null }))).rejects.toThrow(/ALLOCATED_HASH_ONLY_FOR_INSERTED/)

    await expect(captureSourceFile(fakeTx([]).tx, input([
      row({ decision: 'source_only', allocatedHash: undefined }),
    ], {}, { importBatchId: null }))).rejects.toThrow(/SOURCE_ONLY_CORRECTION_ONLY/)
  })

  it('uses OBSERVED_SPAN basis without declared dates, UNKNOWN for empty observed input', async () => {
    const observed = fakeTx([insertedTx])
    await captureSourceFile(observed.tx, input([row()], { declaredPeriodStart: null, declaredPeriodEnd: null }))
    expect(observed.calls.batchCreates[0]).toMatchObject({ basis: 'OBSERVED_SPAN', completeness: 'COMPLETE' })

    const empty = fakeTx([])
    await captureSourceFile(empty.tx, input([], { declaredPeriodStart: null, declaredPeriodEnd: null, inputCount: 0 }, { importBatchId: null }))
    expect(empty.calls.batchCreates[0]).toMatchObject({ basis: 'UNKNOWN', completeness: 'INCOMPLETE', inputCount: 0 })
    expect(empty.calls.lineCreateManys).toHaveLength(0)
  })
})

describe('captureSourceFile — replacement branch (caller checks predecessor/successor/scope; DB constraints enforce)', () => {
  const replacementInput = (rows: CaptureRow[], extractionOverrides: Partial<CaptureInput['extraction']> = {}) =>
    input(rows, extractionOverrides, {
      importBatchId: null,
      replacement: { supersedesBatchId: 'batch-old', reasonCode: 'WRONG_MAPPING' },
    })

  it('persists a complete correction with supersession and absent source_only rows', async () => {
    const { tx, calls } = fakeTx([existingTx])
    const batchId = await captureSourceFile(tx, replacementInput([
      row({ duplicateHash: HR0, decision: 'duplicate', allocatedHash: undefined, amount: 20, description: 'Refund' }),
      row({ decision: 'source_only', allocatedHash: undefined }),
    ]))
    expect(batchId).toBe('batch-created')
    expect(calls.batchCreates[0]).toMatchObject({
      supersedesBatchId: 'batch-old', reasonCode: 'WRONG_MAPPING', importBatchId: null,
      completeness: 'COMPLETE', matchedExistingCount: 1, sourceOnlyCount: 1, insertedCount: 0,
    })
    expect(calls.lineCreateManys[0]).toEqual([
      expect.objectContaining({ outcome: 'MATCHED_EXISTING', transactionId: 'tx-existing' }),
      expect.objectContaining({ outcome: 'SOURCE_ONLY', transactionId: null }),
    ])
  })

  it('rejects source_only whose hash already exists unclaimed in the ledger', async () => {
    const { tx, calls } = fakeTx([txRow('tx-present', HC0, 'import-0')])
    await expect(captureSourceFile(tx, replacementInput([
      row({ decision: 'source_only', allocatedHash: undefined }),
    ]))).rejects.toThrow(/REPLACEMENT_SOURCE_ONLY_EXISTS/)
    expect(calls.batchCreates).toHaveLength(0)
    expect(calls.lineCreateManys).toHaveLength(0)
  })

  it('allows source_only when its hash was already consumed by a duplicate in the same group', async () => {
    // Survivor occ1 is hole-bound to the occ0 duplicate (only other old hash
    // in the group), so the occ1 source_only row's hash is consumed in-group.
    const { tx, calls } = fakeTx([txRow('tx-survivor', HC1, 'import-0')])
    await captureSourceFile(tx, replacementInput([
      row({ duplicateHash: HC0, occurrence: 0, decision: 'duplicate', allocatedHash: undefined }),
      row({ duplicateHash: HC1, occurrence: 1, decision: 'source_only', allocatedHash: undefined }),
    ]))
    expect(calls.lineCreateManys[0]).toEqual([
      expect.objectContaining({ outcome: 'MATCHED_EXISTING', transactionId: 'tx-survivor', bankHash: HC0, occurrence: 0 }),
      expect.objectContaining({ outcome: 'SOURCE_ONLY', transactionId: null, bankHash: HC1, occurrence: 1 }),
    ])
    expect(calls.batchCreates[0]).toMatchObject({ completeness: 'COMPLETE', matchedExistingCount: 1, sourceOnlyCount: 1 })
  })

  it('rejects source_only whose hash was consumed by a duplicate in a different group', async () => {
    const { tx, calls } = fakeTx([existingTx])
    await expect(captureSourceFile(tx, replacementInput([
      row({ duplicateHash: HR0, decision: 'duplicate', allocatedHash: undefined, amount: 20, description: 'Refund' }),
      row({ duplicateHash: HR0, occurrence: 1, decision: 'source_only', allocatedHash: undefined }),
    ]))).rejects.toThrow(/REPLACEMENT_SOURCE_ONLY_EXISTS/)
    expect(calls.batchCreates).toHaveLength(0)
  })

  it('forbids ambiguity and incomplete replacements, writing nothing', async () => {
    const ambiguous = fakeTx([])
    await expect(captureSourceFile(ambiguous.tx, replacementInput([
      row({ decision: 'duplicate', allocatedHash: undefined }),
    ]))).rejects.toThrow(/REPLACEMENT_INCOMPLETE_FORBIDDEN/)
    expect(ambiguous.calls.batchCreates).toHaveLength(0)

    const unverified = fakeTx([])
    await expect(captureSourceFile(unverified.tx, replacementInput([
      row({ decision: 'source_only', allocatedHash: undefined }),
    ], { extractionVerified: false }))).rejects.toThrow(/REPLACEMENT_INCOMPLETE_FORBIDDEN/)

    const unreadable = fakeTx([])
    await expect(captureSourceFile(unreadable.tx, replacementInput([
      row({ decision: 'source_only', allocatedHash: undefined }),
    ], { unreadableCount: 1, inputCount: 2 }))).rejects.toThrow(/REPLACEMENT_INCOMPLETE_FORBIDDEN/)

    const oneSided = fakeTx([])
    await expect(captureSourceFile(oneSided.tx, replacementInput([
      row({ decision: 'source_only', allocatedHash: undefined }),
    ], { declaredPeriodEnd: null }))).rejects.toThrow(/REPLACEMENT_INCOMPLETE_FORBIDDEN/)
    expect(oneSided.calls.batchCreates).toHaveLength(0)
  })

  it('forbids ledger-adding/locked decisions and import provenance in replacement', async () => {
    await expect(captureSourceFile(fakeTx([]).tx, replacementInput([row()])))
      .rejects.toThrow(/REPLACEMENT_DECISION_FORBIDDEN/)
    await expect(captureSourceFile(fakeTx([]).tx, replacementInput([
      row({ decision: 'locked', allocatedHash: undefined }),
    ]))).rejects.toThrow(/REPLACEMENT_DECISION_FORBIDDEN/)
    await expect(captureSourceFile(fakeTx([]).tx, input(
      [row({ decision: 'source_only', allocatedHash: undefined })], {},
      { importBatchId: 'import-9', replacement: { supersedesBatchId: 'batch-old', reasonCode: 'CORRECTED_FILE' } },
    ))).rejects.toThrow(/REPLACEMENT_IMPORT_BATCH_FORBIDDEN/)
  })
})
