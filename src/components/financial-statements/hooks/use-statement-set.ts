'use client'

import { useCallback, useState } from 'react'
import type { PreviewResult } from '@/lib/financial-statements/service'
import { ApiError, statementsApi } from '../fmt'

export type StatementsPreviewData = PreviewResult

/**
 * Client state for one statement set. Mutations run through `run`, which
 * refetches `/preview` afterwards so the rail always shows fresh figures
 * without a `router.refresh()` race.
 */
export function useStatementSet(initial: StatementsPreviewData) {
  const [data, setData] = useState<StatementsPreviewData>(initial)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const fresh = await statementsApi<StatementsPreviewData>(`/api/finance/statements/${initial.set.id}/preview`)
    setData(fresh)
    return fresh
  }, [initial.set.id])

  const run = useCallback(async <T,>(label: string, action: () => Promise<T>): Promise<T> => {
    setBusy(label)
    setError(null)
    try {
      const result = await action()
      await refresh()
      return result
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.')
      throw err
    } finally {
      setBusy(null)
    }
  }, [refresh])

  return { ...data, setData, refresh, run, busy, error, setError }
}

export type StatementSetHandle = ReturnType<typeof useStatementSet>
