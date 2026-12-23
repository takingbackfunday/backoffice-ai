import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUploadStore } from '@/stores/upload-store'
import type { CsvMapping } from '@/lib/csv-processor'
import type { UploadFile } from '@/types'
import { useImportPreview as readPreview } from './use-import-preview'

const hooks = vi.hoisted(() => {
  const states: unknown[] = []
  const refs: { current: unknown }[] = []
  const effects: { deps: readonly unknown[]; cleanup?: (() => void) | void }[] = []
  let stateIndex = 0
  let refIndex = 0
  let effectIndex = 0
  let pendingEffects: (() => void)[] = []

  return {
    beginRender() { stateIndex = 0; refIndex = 0; effectIndex = 0 },
    flushEffects() {
      const pending = pendingEffects
      pendingEffects = []
      for (const effect of pending) effect()
    },
    unmount() { for (const effect of effects) effect.cleanup?.() },
    reset() { states.length = 0; refs.length = 0; effects.length = 0; pendingEffects = [] },
    useState<T>(initial: T): [T, (value: T) => void] {
      const index = stateIndex++
      if (index >= states.length) states[index] = initial
      return [states[index] as T, (value) => { states[index] = value }]
    },
    useRef<T>(initial: T) {
      const index = refIndex++
      if (index >= refs.length) refs[index] = { current: initial }
      return refs[index] as { current: T }
    },
    useEffect(effect: () => (() => void) | void, deps: readonly unknown[]) {
      const index = effectIndex++
      const previous = effects[index]
      if (previous && previous.deps.length === deps.length && deps.every((value, i) => Object.is(value, previous.deps[i]))) return
      const next = { deps, cleanup: undefined as (() => void) | void }
      effects[index] = next
      pendingEffects.push(() => { previous?.cleanup?.(); next.cleanup = effect() })
    },
  }
})

vi.mock('react', () => ({
  useState: hooks.useState,
  useRef: hooks.useRef,
  useEffect: hooks.useEffect,
}))
vi.mock('@/stores/upload-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/upload-store')>()
  const store = actual.useUploadStore
  return {
    useUploadStore: Object.assign(<T>(selector: (state: ReturnType<typeof store.getState>) => T) => selector(store.getState()), store),
  }
})

const MAPPING: Partial<CsvMapping> = { dateCol: 'Date', descCol: 'Description', amountCol: 'Amount', amountSign: 'normal' }
const FILE: UploadFile = {
  filename: 'statement.csv',
  headers: ['Date', 'Description', 'Amount'],
  csvText: 'Date,Description,Amount\n2026-01-01,Coffee,-4.50',
  source: 'csv',
}

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>
let onAccountArchived: ReturnType<typeof vi.fn<(accountId: string) => void>>

function render(accountId: string | null) {
  hooks.beginRender()
  const result = readPreview({
    mapping: MAPPING,
    isValid: true,
    accountId,
    files: [FILE],
    onAccountArchived,
  })
  hooks.flushEffects()
  return result
}

beforeEach(() => {
  hooks.reset()
  useUploadStore.getState().reset()
  useUploadStore.setState({ accountId: 'acc-at-preview' })
  fetchMock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetchMock)
  onAccountArchived = vi.fn<(accountId: string) => void>()
  vi.useFakeTimers()
})

afterEach(() => {
  hooks.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useUploadStore.setState(useUploadStore.getInitialState(), true)
})

describe('useImportPreview archived account (409 ACCOUNT_ARCHIVED)', () => {
  it('clears preview rows and the stale selection, and drops the archived destination', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      data: null,
      error: 'Restore this account in Bank Accounts first.',
      code: 'ACCOUNT_ARCHIVED',
    }), { status: 409 }))

    render('acc-at-preview')
    await vi.advanceTimersByTimeAsync(400)

    expect(fetchMock).toHaveBeenCalledWith('/api/upload', expect.objectContaining({
      body: expect.stringContaining('"accountId":"acc-at-preview"'),
    }))
    expect(useUploadStore.getState().accountId).toBeNull()
    expect(onAccountArchived).toHaveBeenCalledTimes(1)
    expect(onAccountArchived).toHaveBeenCalledWith('acc-at-preview')

    // The parent re-renders with the cleared selection: preview stays empty
    // and the explanation remains visible instead of a silent substitution.
    const result = render(null)
    expect(result.previewRows).toEqual([])
    expect(result.previewError).toContain('archived')
    expect(result.previewError).toContain('not picked a replacement')
  })

  it('keeps the selection and surfaces mapping errors for other failures', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      data: null,
      error: 'Check your column mapping.',
    }), { status: 400 }))

    render('acc-at-preview')
    await vi.advanceTimersByTimeAsync(400)
    const result = render('acc-at-preview')

    expect(useUploadStore.getState().accountId).toBe('acc-at-preview')
    expect(onAccountArchived).not.toHaveBeenCalled()
    expect(result.previewRows).toEqual([])
    expect(result.previewError).toBe('Check your column mapping.')
  })
})
