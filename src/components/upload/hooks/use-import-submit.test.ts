import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUploadStore } from '@/stores/upload-store'
import type { FilePreviewMeta, PreviewRow, UploadFile } from '@/types'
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

const CSV_FILE: UploadFile = { filename: 'statement.csv', headers: ['Date'], csvText: 'Date\n2026-01-01', source: 'csv' }

function render(overrides: {
  onBankChecks?: (checks: unknown) => void
  files?: UploadFile[]
  previewRows?: PreviewRow[]
  mapping?: Record<string, string>
  unreadableCount?: number
  perFile?: FilePreviewMeta[]
} = {}) {
  hooks.beginRender()
  return readSubmit({
    accountId: 'acc-at-commit',
    files: overrides.files ?? [CSV_FILE],
    previewRows: overrides.previewRows ?? [ROW],
    csvHeaders: ['Date'],
    mapping: overrides.mapping ?? { dateCol: 'Date' },
    source: 'csv',
    unreadableCount: overrides.unreadableCount ?? 0,
    defaults: {},
    perFile: overrides.perFile ?? [],
    onAccountArchived,
    onBankChecks: overrides.onBankChecks,
  })
}

function mockOk(perFile: object[] = [{ filename: 'statement.csv', imported: 1, duplicates: 0, excluded: 0, locked: 0 }]) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({
    data: { imported: 1, skipped: 0, duplicates: 0, excluded: 0, jobIds: [], perFile },
  }), { status: 200 }))
}

function sentBody() {
  return JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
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

describe('useImportSubmit source manifest echo', () => {
  it('sends the result to this dialog only, never to the shared store or another account', async () => {
    const onBankChecks = vi.fn()
    const bankChecks = { kind: 'failed', asOf: '2026-12-28T12:00:00Z' }
    const response = () => new Response(JSON.stringify({ data: { imported: 1, bankChecks } }))
    fetchMock.mockResolvedValueOnce(response()).mockResolvedValueOnce(response())
    await render({ onBankChecks }).submit()
    expect(onBankChecks).toHaveBeenCalledWith(bankChecks)
    expect(useUploadStore.getState().lastImport).not.toHaveProperty('bankChecks')
    const pending = render({ onBankChecks }).submit()
    useUploadStore.getState().reset()
    useUploadStore.getState().setAccountId('other')
    await pending
    expect(onBankChecks).toHaveBeenCalledTimes(1)
    expect(useUploadStore.getState().lastImport).toBeNull()
  })

  const BANK_FILE: UploadFile = {
    ...CSV_FILE,
    original: { kind: 'bank', sessionId: 's1', artifactId: 'a1', filename: 'bank.csv', mimeType: 'text/csv' },
  }
  const DUP_ROW: PreviewRow = {
    ...ROW, duplicateHash: 'h2', isDuplicate: true, fileIndex: 1, occurrence: 1, existingCount: 2,
    rawData: { Date: '2026-01-01', Amount: '-4.50' },
  }
  const meta = (filename: string, sourceManifest?: string): FilePreviewMeta => ({
    filename, rowCount: 1, unreadable: 0, ...(sourceManifest && { sourceManifest, canCheckExisting: true }),
  })

  it('requests capture with each CSV token, rows in order and exact mapping', async () => {
    const mapping = { dateCol: 'Date', descCol: 'Description', amountCol: 'Amount', amountSign: 'normal', dateFormat: 'YYYY-MM-DD' }
    mockOk([
      { filename: 'statement.csv', imported: 1, duplicates: 0, excluded: 0, locked: 0, sourceManifest: 'must-not-be-stored' },
      { filename: 'statement.csv', imported: 0, duplicates: 1, excluded: 0, locked: 0 },
    ])

    await render({
      files: [CSV_FILE, CSV_FILE],
      previewRows: [ROW, DUP_ROW],
      mapping,
      perFile: [meta('statement.csv', 'token-file-0'), meta('statement.csv', 'token-file-1')],
    }).submit()

    const body = sentBody()
    expect(body.sourceAction).toBe('capture')
    expect(body.files[0]).toMatchObject({ source: 'csv', sourceManifest: 'token-file-0' })
    expect(body.files[1]).toMatchObject({ source: 'csv', sourceManifest: 'token-file-1' })
    expect(body.profile).toEqual({ headers: ['Date'], mapping, source: 'csv' })
    // Original order, skipped rows included, bank facts/rawData/occurrence untouched.
    expect(body.files[1].rows).toEqual([expect.objectContaining({
      date: '2026-01-01', amount: -4.5, description: 'Coffee', skip: true,
      occurrence: 1, existingCount: 2, duplicateHash: 'h2', rawData: { Date: '2026-01-01', Amount: '-4.50' },
    })])
    // Tokens never carried into completion state.
    expect(useUploadStore.getState().lastImport?.perFile?.[0]).not.toHaveProperty('sourceManifest')
  })

  it('sends no manifest and no sourceAction on the legacy manifest-free path', async () => {
    mockOk()
    await render().submit()
    const body = sentBody()
    expect(body.files[0]).toMatchObject({ source: 'csv' })
    expect(body.files[0]).not.toHaveProperty('sourceManifest')
    expect(body).not.toHaveProperty('sourceAction')
  })

  it('sends top-level sourceAction check_existing only for an all-replay submission', async () => {
    mockOk([{ filename: 'statement.csv', imported: 0, duplicates: 1, excluded: 0, locked: 0 }])
    await render({
      previewRows: [{ ...ROW, isDuplicate: true, existingCount: 1 }],
      perFile: [meta('statement.csv', 'token-file-0')],
    }).submit('check_existing')

    const body = sentBody()
    expect(body.sourceAction).toBe('check_existing')
    expect(body.files[0]).toMatchObject({ source: 'csv', sourceManifest: 'token-file-0' })
    expect(body.files[0].rows[0]).toMatchObject({ skip: true, duplicateHash: 'h1' })
  })

  it('never auto-submits or sends check_existing for selected, manifest-free, or zero-selected normal imports', async () => {
    // Selected row present: check_existing must not fire.
    await render({ perFile: [meta('statement.csv', 'token-file-0')] }).submit('check_existing')
    expect(fetchMock).not.toHaveBeenCalled()

    // All duplicate but no manifest (flag off): check_existing must not fire.
    await render({ previewRows: [{ ...ROW, isDuplicate: true }] }).submit('check_existing')
    expect(fetchMock).not.toHaveBeenCalled()

    // Zero selected on the normal path: still blocked as before.
    await render({ previewRows: [{ ...ROW, isDuplicate: true }], perFile: [meta('statement.csv', 'token-file-0')] }).submit()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('excludes bank-worker artifacts from manifest echo and from check_existing', async () => {
    mockOk()
    await render({ files: [BANK_FILE], perFile: [meta('statement.csv', 'token-file-0')] }).submit()
    const body = sentBody()
    expect(body.files[0]).not.toHaveProperty('sourceManifest')

    fetchMock.mockClear()
    await render({
      files: [BANK_FILE],
      previewRows: [{ ...ROW, isDuplicate: true }],
      perFile: [meta('statement.csv', 'token-file-0')],
    }).submit('check_existing')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
