'use client'

import { useCallback, useEffect, useState } from 'react'
import { aiColumnHelpPatch, resolveAiSettings, type EffectiveAiSettings } from '@/lib/ai-settings'
import { parsePreferences } from '@/types/preferences'

const FAIL_CLOSED_SETTINGS: EffectiveAiSettings = {
  enabled: false,
  csvMappingValidation: false,
  ruleSuggestions: false,
}

async function readPreferences(fetchImpl: typeof fetch, signal?: AbortSignal) {
  const res = await fetchImpl('/api/preferences', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!res.ok) return FAIL_CLOSED_SETTINGS
  const json = await res.json().catch(() => null)
  return resolveAiSettings(parsePreferences(json?.data))
}

/** Loads effective AI settings for the Upload column-help switch. Fails closed. */
export async function loadAiColumnHelpSettings(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<EffectiveAiSettings> {
  try {
    return await readPreferences(fetchImpl, signal)
  } catch (err) {
    if (signal?.aborted) throw err
    return FAIL_CLOSED_SETTINGS
  }
}

/** Persists the Upload switch (master + CSV consent) and returns the server's effective settings. */
export async function saveAiColumnHelpSetting(
  fetchImpl: typeof fetch,
  current: EffectiveAiSettings | null,
  next: boolean,
): Promise<EffectiveAiSettings> {
  const res = await fetchImpl('/api/preferences', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ aiSettings: aiColumnHelpPatch(current, next) }),
  })
  if (!res.ok) throw new Error('Failed to save AI column help')
  const json = await res.json().catch(() => null)
  if (!json?.data) throw new Error('Missing preferences in save response')
  return resolveAiSettings(parsePreferences(json.data))
}

export function useAiColumnHelp() {
  const [settings, setSettings] = useState<EffectiveAiSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    loadAiColumnHelpSettings(fetch, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setSettings(next)
      })
      .catch(() => {
        if (!controller.signal.aborted) setSettings(FAIL_CLOSED_SETTINGS)
      })
    return () => controller.abort()
  }, [])

  const loaded = settings !== null
  const enabled = loaded && settings.enabled && settings.csvMappingValidation

  const setEnabled = useCallback(async (next: boolean) => {
    if (!settings || saving) return
    const prev = settings
    setSaving(true)
    setError(null)
    // Turning OFF applies immediately to stop requests. Turning ON waits for the
    // consent save so the validation gate cannot read stale preferences first.
    if (!next) {
      setSettings({ enabled: prev.enabled, csvMappingValidation: false, ruleSuggestions: prev.ruleSuggestions })
    }
    try {
      const saved = await saveAiColumnHelpSetting(fetch, prev, next)
      setSettings(saved)
    } catch {
      setSettings(prev)
      setError('Could not save AI column help — try again')
    } finally {
      setSaving(false)
    }
  }, [settings, saving])

  return { loaded, enabled, saving, error, setEnabled }
}
