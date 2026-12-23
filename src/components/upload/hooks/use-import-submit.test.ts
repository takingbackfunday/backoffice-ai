import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUploadStore } from '@/stores/upload-store'
import type { PreviewRow } from '@/types'
import { useImportSubmit as readSubmit } from './use-import-submit'

const hooks = vi.hoisted(() => {
  const states: unknown[] = []
  let stateIndex = 0
  return {
    beginRender() { stateIndex = 0 },
    reset() { states.length = 0 },
    useState<T>(initial: T): [T, (value: T) => void] {
      const index = stateIndex++
      if (index >= states.length) states[index] = initial
      return [states[index] as T, (value) => { states[index] = value }]
    },
  }
})

vi.mock('react', () => ({ useState: hooks.useState }))
vi.mock('@/stores/upload-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/upload-store')>()
  const store = actual.useUploadStore
  return {
    useUploadStore: Object.assign(<T>(selector: (state: ReturnType<typeof store.getState>) => T) => selector(store.getState()), store),
  }
})

const ROW = {
  date: '2026-01-01', amount: -4.5, description: 'Coffee', duplicateHash: 'h1',
  isDuplicate: false, rawData: {}, suggestedCategory: null, suggestedCategoryId: null,
  payeeId: null, suggestionConfidence: null, matchedRuleId: null,
} as PreviewRow

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>
let onAccountArchived: ReturnType<typeof vi.fn<(accountId: string) => void>>

function render() {
  hooks.beginRender()
  return readSubmit({
    accountId: 'acc-at-commit',
    files: [{ filename: 'statement.csv', headers: ['Date'], csvText: 'Date\n2026-01-01', source: 'csv' }],
    previewRows: [ROW],
    csvHeaders: ['Date'],
    mapping: { dateCol: 'Date' },
    source: 'csv',
    unreadableCount: 0,
    defaults: {},
    perFile: [],
    onAccountArchived,
  })
}

beforeEach(() => {
  hooks.reset()
  useUploadStore.getState().reset()
  useUploadStore.setState({ accountId: 'acc-at-commit' })
  fetchMock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetchMock)
  onAccountArchived = vi.fn<(accountId: string) => void>()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useUploadStore.setState(useUploadStore.getInitialState(), true)
})

describe('useImportSubmit archived account (409 ACCOUNT_ARCHIVED)', () => {
  it('clears the stale destination, drops it via callback, and imports nothing', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      data: null,
      error: 'Restore this account in Bank Accounts first.',
      code: 'ACCOUNT_ARCHIVED',
    }), { status: 409 }))

    await render().submit()
    const result = render()

    expect(fetchMock).toHaveBeenCalledWith('/api/transactions/import', expect.objectContaining({
      body: expect.stringContaining('"accountId":"acc-at-commit"'),
    }))
    expect(useUploadStore.getState().accountId).toBeNull()
    expect(onAccountArchived).toHaveBeenCalledTimes(1)
    expect(onAccountArchived).toHaveBeenCalledWith('acc-at-commit')
    expect(result.importErrorCode).toBe('ACCOUNT_ARCHIVED')
    expect(result.importError).toContain('archived')
    expect(result.importError).toContain('not picked a replacement')
    expect(useUploadStore.getState().lastImport).toBeNull()
    expect(useUploadStore.getState().step).toBe('upload')
  })

  it('keeps the destination for other conflicts (e.g. a stale preview)', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      data: null,
      error: 'The records changed. Refresh and review the new details.',
      code: 'STALE_PREVIEW',
    }), { status: 409 }))

    await render().submit()
    const result = render()

    expect(useUploadStore.getState().accountId).toBe('acc-at-commit')
    expect(onAccountArchived).not.toHaveBeenCalled()
    expect(result.importErrorCode).toBeNull()
    expect(result.importError).toContain('records changed')
  })
})
