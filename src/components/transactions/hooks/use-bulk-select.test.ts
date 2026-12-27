import { describe, expect, it, vi } from 'vitest'
import {
  BULK_DELETE_UNKNOWN_MESSAGE,
  blockedSelectedCount,
  computeCascadeCounts,
  computeDateSpan,
  executeBulkDelete,
  formatBulkDeleteSuccess,
  formatCalendarDay,
  parseBulkDeleteResponse,
  pruneSelection,
  withoutIds,
  type BulkDeleteRowLike,
} from './use-bulk-select'

const row = (over: BulkDeleteRowLike): BulkDeleteRowLike => over

const rows: BulkDeleteRowLike[] = [
  row({ id: 'a', date: '2026-01-15T00:00:00.000Z', description: 'Coffee', receipts: [{ id: 'r1' }], splits: [] }),
  row({ id: 'b', date: '2026-01-10', description: 'Salary' }),
  row({
    id: 'c',
    date: new Date('2026-01-20T00:00:00.000Z'),
    description: 'Rent',
    receipts: [{ id: 'r2' }, { id: 'r3' }],
    splits: [{ id: 's1' }, { id: 's2' }],
  }),
]

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('computeCascadeCounts', () => {
  it('sums split and receipt counts over the selected rows only', () => {
    expect(computeCascadeCounts(rows, ['a', 'c'])).toEqual({ splitCount: 2, receiptCount: 3 })
    expect(computeCascadeCounts(rows, ['b'])).toEqual({ splitCount: 0, receiptCount: 0 })
  })

  it('ignores unknown ids and rows without splits/receipts arrays', () => {
    expect(computeCascadeCounts(rows, ['missing'])).toEqual({ splitCount: 0, receiptCount: 0 })
    expect(computeCascadeCounts(rows, [])).toEqual({ splitCount: 0, receiptCount: 0 })
  })
})

describe('computeDateSpan / formatCalendarDay', () => {
  it('returns min/max calendar days across ISO strings and Dates', () => {
    expect(computeDateSpan(rows, ['a', 'b', 'c'])).toEqual({ from: '2026-01-10', to: '2026-01-20' })
    expect(computeDateSpan(rows, ['b'])).toEqual({ from: '2026-01-10', to: '2026-01-10' })
  })

  it('returns null when no selected row has a usable date', () => {
    expect(computeDateSpan(rows, [])).toBeNull()
    expect(computeDateSpan([row({ id: 'z', date: 'not-a-date' })], ['z'])).toBeNull()
  })

  it('rejects invalid calendar pieces', () => {
    expect(formatCalendarDay('2026-13-01')).toBeNull()
    expect(formatCalendarDay('2026-01-32')).toBeNull()
    expect(formatCalendarDay('2026-01-10T00:00:00.000Z')).toBe('2026-01-10')
    expect(formatCalendarDay(new Date('garbage'))).toBeNull()
    expect(formatCalendarDay(null)).toBeNull()
  })
})

describe('formatBulkDeleteSuccess', () => {
  it('pluralises correctly and notes unlinked receipts only when > 0', () => {
    expect(formatBulkDeleteSuccess(1, 0)).toBe('Deleted 1 transaction.')
    expect(formatBulkDeleteSuccess(3, 0)).toBe('Deleted 3 transactions.')
    expect(formatBulkDeleteSuccess(1, 1)).toBe('Deleted 1 transaction. 1 linked receipt was unlinked.')
    expect(formatBulkDeleteSuccess(2, 4)).toBe('Deleted 2 transactions. 4 linked receipts were unlinked.')
  })
})

describe('selection helpers (blocked deselect / refresh prune)', () => {
  it('deselect blocked removes only blocker ids', () => {
    expect([...withoutIds(new Set(['a', 'b', 'c']), ['b'])]).toEqual(['a', 'c'])
  })

  it('prune keeps survivors of a refresh and drops gone ids', () => {
    const survivors = rows.filter((r) => r.id !== 'b')
    expect([...pruneSelection(new Set(['a', 'b', 'c']), survivors)]).toEqual(['a', 'c'])
    expect([...pruneSelection(new Set(['a']), survivors)]).toEqual(['a'])
  })

  it('counts distinct blocked ids still selected', () => {
    const blockers = [
      { id: 'a', code: 'LINKED_BILL', message: 'm' },
      { id: 'a', code: 'LINKED_BILL', message: 'm' },
      { id: 'z', code: 'NOT_FOUND', message: 'm' },
    ]
    expect(blockedSelectedCount(new Set(['a', 'b']), blockers)).toBe(1)
    expect(blockedSelectedCount(new Set(['b']), blockers)).toBe(0)
  })
})

describe('parseBulkDeleteResponse (SDD envelope)', () => {
  it('200 success with exact deletedCount/deletedIds/unlinkedReceiptCount', () => {
    expect(
      parseBulkDeleteResponse(200, {
        data: { deletedCount: 2, deletedIds: ['a', 'b'], unlinkedReceiptCount: 1 },
        error: null,
      }),
    ).toEqual({ kind: 'success', deletedCount: 2, deletedIds: ['a', 'b'], unlinkedReceiptCount: 1 })
  })

  it('malformed 200 payloads are unknown, never success', () => {
    expect(parseBulkDeleteResponse(200, { data: null, error: null })).toEqual({ kind: 'unknown' })
    expect(
      parseBulkDeleteResponse(200, { data: { deletedCount: 2, deletedIds: ['a'], unlinkedReceiptCount: 0 }, error: null }),
    ).toEqual({ kind: 'unknown' })
    expect(
      parseBulkDeleteResponse(200, { data: { deletedCount: '2', deletedIds: ['a', 'b'], unlinkedReceiptCount: 0 }, error: null }),
    ).toEqual({ kind: 'unknown' })
    expect(parseBulkDeleteResponse(200, null)).toEqual({ kind: 'unknown' })
  })

  it('409 BULK_DELETE_BLOCKED surfaces blockers verbatim (incl. date)', () => {
    const blockers = [
      { id: 'b', code: 'LINKED_BILL', message: 'Linked to a bill. Unlink or correct the bill first.' },
      { id: 'a', code: 'PERIOD_LOCKED', message: 'This period is locked.', date: '2026-01-15' },
    ]
    expect(
      parseBulkDeleteResponse(409, {
        data: { deletedCount: 0, blockers },
        error: 'Blocked',
        meta: { code: 'BULK_DELETE_BLOCKED' },
      }),
    ).toEqual({ kind: 'blocked', blockers })
  })

  it('409 CONFIRMATION_STALE surfaces fresh cascadeCounts', () => {
    expect(
      parseBulkDeleteResponse(409, {
        data: { deletedCount: 0, blockers: [], cascadeCounts: { splitCount: 5, receiptCount: 2 } },
        error: 'Stale',
        meta: { code: 'CONFIRMATION_STALE' },
      }),
    ).toEqual({ kind: 'stale', cascadeCounts: { splitCount: 5, receiptCount: 2 } })
  })

  it('409 without a recognised code still parses by payload shape', () => {
    expect(
      parseBulkDeleteResponse(409, {
        data: { deletedCount: 0, blockers: [{ id: 'a', code: 'LINKED_DEPOSIT', message: 'm' }] },
        error: 'x',
      }),
    ).toEqual({ kind: 'blocked', blockers: [{ id: 'a', code: 'LINKED_DEPOSIT', message: 'm' }] })
    expect(
      parseBulkDeleteResponse(409, {
        data: { deletedCount: 0, cascadeCounts: { splitCount: 1, receiptCount: 0 } },
        error: 'x',
      }),
    ).toEqual({ kind: 'stale', cascadeCounts: { splitCount: 1, receiptCount: 0 } })
  })

  it('malformed 409 payloads are unknown (selection preserved, refresh offered)', () => {
    expect(parseBulkDeleteResponse(409, { data: null, error: 'x', meta: { code: 'BULK_DELETE_BLOCKED' } })).toEqual({
      kind: 'unknown',
    })
    expect(
      parseBulkDeleteResponse(409, {
        data: { blockers: [{ id: 1, code: 'X', message: 'm' }] },
        error: 'x',
        meta: { code: 'BULK_DELETE_BLOCKED' },
      }),
    ).toEqual({ kind: 'unknown' })
    expect(
      parseBulkDeleteResponse(409, {
        data: { cascadeCounts: { splitCount: -1, receiptCount: 0 } },
        error: 'x',
        meta: { code: 'CONFIRMATION_STALE' },
      }),
    ).toEqual({ kind: 'unknown' })
  })

  it('5xx is always unknown, even with a success-shaped body', () => {
    expect(
      parseBulkDeleteResponse(500, {
        data: { deletedCount: 1, deletedIds: ['a'], unlinkedReceiptCount: 0 },
        error: null,
      }),
    ).toEqual({ kind: 'unknown' })
    expect(parseBulkDeleteResponse(503, null)).toEqual({ kind: 'unknown' })
  })

  it('400 surfaces the envelope error message', () => {
    expect(parseBulkDeleteResponse(400, { data: null, error: 'ids: too big' })).toEqual({
      kind: 'error',
      message: 'ids: too big',
    })
    expect(parseBulkDeleteResponse(400, null)).toEqual({ kind: 'error', message: 'Delete request was rejected.' })
  })
})

describe('executeBulkDelete', () => {
  it('POSTs {ids, confirmCascade} to /api/transactions/bulk-delete exactly once', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(200, { data: { deletedCount: 1, deletedIds: ['a'], unlinkedReceiptCount: 0 }, error: null }),
    )
    const outcome = await executeBulkDelete({
      ids: ['a'],
      confirmCascade: { splitCount: 0, receiptCount: 1 },
      fetchFn: fetchFn as unknown as typeof fetch,
    })
    expect(outcome).toEqual({ kind: 'success', deletedCount: 1, deletedIds: ['a'], unlinkedReceiptCount: 0 })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/transactions/bulk-delete')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ ids: ['a'], confirmCascade: { splitCount: 0, receiptCount: 1 } })
  })

  it('does not claim success for a different selection of the same size', async () => {
    const fetchFn = async () => jsonResponse(200, {
      data: { deletedIds: ['b'], deletedCount: 1, unlinkedReceiptCount: 0 },
    })
    await expect(executeBulkDelete({
      ids: ['a'], confirmCascade: { splitCount: 0, receiptCount: 0 }, fetchFn,
    })).resolves.toEqual({ kind: 'unknown' })
  })

  it('409 blocked is not retried and returns blockers', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(409, {
        data: { deletedCount: 0, blockers: [{ id: 'a', code: 'LINKED_BILL', message: 'Linked.' }] },
        error: 'Blocked',
        meta: { code: 'BULK_DELETE_BLOCKED' },
      }),
    )
    await expect(
      executeBulkDelete({ ids: ['a'], confirmCascade: { splitCount: 0, receiptCount: 0 }, fetchFn: fetchFn as unknown as typeof fetch }),
    ).resolves.toEqual({ kind: 'blocked', blockers: [{ id: 'a', code: 'LINKED_BILL', message: 'Linked.' }] })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('network rejection is unknown (no false success, no retry)', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(
      executeBulkDelete({ ids: ['a'], confirmCascade: { splitCount: 0, receiptCount: 0 }, fetchFn: fetchFn as unknown as typeof fetch }),
    ).resolves.toEqual({ kind: 'unknown' })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('5xx is unknown', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(502, { data: null, error: 'Bad gateway' }))
    await expect(
      executeBulkDelete({ ids: ['a'], confirmCascade: { splitCount: 0, receiptCount: 0 }, fetchFn: fetchFn as unknown as typeof fetch }),
    ).resolves.toEqual({ kind: 'unknown' })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('timeout abort is unknown', async () => {
    const fetchFn = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
        }),
    )
    await expect(
      executeBulkDelete({
        ids: ['a'],
        confirmCascade: { splitCount: 0, receiptCount: 0 },
        fetchFn: fetchFn as unknown as typeof fetch,
        timeoutMs: 10,
      }),
    ).resolves.toEqual({ kind: 'unknown' })
  })

  it('unparseable 200 body is unknown', async () => {
    const fetchFn = vi.fn(async () => new Response('not json', { status: 200 }))
    await expect(
      executeBulkDelete({ ids: ['a'], confirmCascade: { splitCount: 0, receiptCount: 0 }, fetchFn: fetchFn as unknown as typeof fetch }),
    ).resolves.toEqual({ kind: 'unknown' })
  })
})

describe('unknown message copy (SDD §3)', () => {
  it('matches the required lost-response wording', () => {
    expect(BULK_DELETE_UNKNOWN_MESSAGE).toBe(
      'Connection lost while deleting. Some or all selected entries may already have been deleted — refresh before trying again.',
    )
  })
})
