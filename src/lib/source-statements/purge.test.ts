import { describe, expect, it } from 'vitest'
import type { Prisma } from '@/generated/prisma/client'
import { countSourceStatementsForOwner, purgeSourceStatementsForOwner } from './purge'

function fakeTx(result: unknown[]) {
  const calls: unknown[][] = []
  const tx = {
    $queryRaw: async (...args: unknown[]) => {
      calls.push(args)
      return result
    },
  } as unknown as Prisma.TransactionClient
  return { tx, calls }
}

describe('purgeSourceStatementsForOwner', () => {
  it('delegates to the single restricted SQL purge function and returns counts', async () => {
    const { tx, calls } = fakeTx([{ batches_deleted: BigInt(2), lines_deleted: 5 }])
    const result = await purgeSourceStatementsForOwner(tx, ' owner-1 ')
    expect(result).toEqual({ batchesDeleted: 2, linesDeleted: 5 })
    expect(calls).toHaveLength(1)
    const [strings, ...values] = calls[0] as [TemplateStringsArray, ...unknown[]]
    expect(strings.join('')).toContain('backoffice_purge_source_statements_for_owner')
    expect(values).toEqual(['owner-1'])
  })

  it('refuses an empty owner without touching the database', async () => {
    const { tx, calls } = fakeTx([])
    await expect(purgeSourceStatementsForOwner(tx, '  ')).rejects.toThrow('non-empty owner userId')
    expect(calls).toHaveLength(0)
  })
})

describe('countSourceStatementsForOwner', () => {
  it('returns owner-scoped remaining counts', async () => {
    const { tx } = fakeTx([{ batches: 0, lines: BigInt(0) }])
    await expect(countSourceStatementsForOwner(tx, 'owner-1')).resolves.toEqual({ batches: 0, lines: 0 })
  })

  it('refuses an empty owner', async () => {
    const { tx, calls } = fakeTx([])
    await expect(countSourceStatementsForOwner(tx, '')).rejects.toThrow('non-empty owner userId')
    expect(calls).toHaveLength(0)
  })
})
