import type { UserPreferenceData } from '@/types/preferences'
import { shouldValidateCsvMappingWithAi } from '@/lib/ai-settings'

export interface MappingValidationRequest {
  headers: string[]
  sampleRows: Record<string, string>[]
  mapping: unknown
}

/**
 * Client-side gate for the CSV AI mapping validator.
 *
 * Always reads the user's AI preferences first and skips
 * POST /api/llm/validate-mapping entirely unless BOTH `aiSettings.enabled` and
 * `aiSettings.csvMappingValidation` are effectively on. Users without stored
 * AI settings are OFF until one-time consent; an explicit `false` skips with
 * zero rows sent to OpenRouter. Manual mapping always works.
 */
export async function requestMappingValidation(
  params: MappingValidationRequest,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<{ skipped: boolean; data?: unknown }> {
  const fetchFn = opts.fetchImpl ?? fetch
  const prefRes = await fetchFn('/api/preferences', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: opts.signal,
  })
  if (!prefRes.ok) return { skipped: true }
  const prefJson = await prefRes.json().catch(() => null)
  const prefs = prefJson?.data as UserPreferenceData | undefined
  if (!shouldValidateCsvMappingWithAi(prefs)) {
    return { skipped: true }
  }

  const res = await fetchFn('/api/llm/validate-mapping', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal: opts.signal,
  })
  if (!res.ok) return { skipped: false }
  const json = await res.json().catch(() => null)
  return { skipped: false, data: json?.error ? undefined : json?.data }
}
