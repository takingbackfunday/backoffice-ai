'use client'

import { useEffect, useState } from 'react'
import type { ScopedStatementChecks } from '@/lib/source-statements/check'

export interface SourceChecksParams {
  accountId?: string | null
  dateFrom?: string
  dateTo?: string
  refreshKey?: number
}

export interface SourceChecksState {
  key: string
  data: ScopedStatementChecks | null
  error: string | null
  loading: boolean
}

export const IDLE_SOURCE_CHECKS_STATE: SourceChecksState = {
  key: '',
  data: null,
  error: null,
  loading: false,
}

const LOAD_FAILED = 'Could not load the bank check.'

/** The cache key for one account/scope/refresh tuple; `''` means inactive (never fetch). */
export function sourceChecksKey({ accountId, dateFrom, dateTo, refreshKey }: SourceChecksParams): string {
  if (!accountId) return ''
  return `${accountId}|${dateFrom ?? ''}|${dateTo ?? ''}|${refreshKey ?? 0}`
}

export function buildSourceChecksUrl({ accountId, dateFrom, dateTo }: SourceChecksParams): string {
  const params = new URLSearchParams({ accountId: accountId ?? '' })
  if (dateFrom) params.set('dateFrom', dateFrom)
  if (dateTo) params.set('dateTo', dateTo)
  return `/api/transactions/source-checks?${params}`
}

/**
 * Starting a load always drops any prior result: while a new account, scope,
 * or post-edit refresh is in flight the UI must never flash the previous
 * account's checks (SDD §8).
 */
export function beginSourceChecksLoad(key: string): SourceChecksState {
  return { key, data: null, error: null, loading: true }
}

/** Only the state recorded for the *current* key is visible; anything else reads as loading with no data. */
export function visibleSourceChecks(
  state: SourceChecksState,
  key: string,
): { checks: ScopedStatementChecks | null; loading: boolean; error: string | null } {
  if (!key) return { checks: null, loading: false, error: null }
  if (state.key !== key) return { checks: null, loading: true, error: null }
  return { checks: state.data, loading: state.loading, error: state.error }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/** One scoped read; malformed or failed responses reject instead of returning a guessed result. */
export async function fetchSourceChecks(
  params: SourceChecksParams & { signal?: AbortSignal; fetchFn?: typeof fetch },
): Promise<ScopedStatementChecks> {
  const fetchFn = params.fetchFn ?? fetch
  const response = await fetchFn(buildSourceChecksUrl(params), {
    signal: params.signal,
    cache: 'no-store',
  })
  let json: unknown
  try {
    json = await response.json()
  } catch {
    throw new Error(LOAD_FAILED)
  }
  if (!response.ok) {
    const message = (json as { error?: unknown } | null)?.error
    throw new Error(typeof message === 'string' && message.trim() ? message : LOAD_FAILED)
  }
  const body = json as { asOf?: unknown; checks?: unknown } | null
  if (!body || typeof body.asOf !== 'string' || !Array.isArray(body.checks)) {
    throw new Error(LOAD_FAILED)
  }
  return { asOf: body.asOf, checks: body.checks as ScopedStatementChecks['checks'] }
}

/**
 * Read-only return-visit checks for the selected account. Fetches only while
 * enabled with an account selected, cancels stale requests on every dep
 * change, keys its state by account + date scope + `refreshKey`, and never
 * exposes a prior account's result while loading or after an error.
 */
export function useSourceChecks({ enabled, accountId, dateFrom, dateTo, refreshKey }: SourceChecksParams & { enabled: boolean }) {
  const key = enabled ? sourceChecksKey({ accountId, dateFrom, dateTo, refreshKey }) : ''
  const [state, setState] = useState<SourceChecksState>(IDLE_SOURCE_CHECKS_STATE)

  useEffect(() => {
    if (!key || !accountId) return
    const controller = new AbortController()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keyed reset: a new account/scope must never show the prior result while loading
    setState((prev) => (prev.key === key ? prev : beginSourceChecksLoad(key)))
    fetchSourceChecks({ accountId, dateFrom, dateTo, signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setState({ key, data, error: null, loading: false })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return
        setState({
          key,
          data: null,
          error: error instanceof Error && error.message ? error.message : LOAD_FAILED,
          loading: false,
        })
      })
    return () => controller.abort()
  }, [key, accountId, dateFrom, dateTo])

  return visibleSourceChecks(state, key)
}
