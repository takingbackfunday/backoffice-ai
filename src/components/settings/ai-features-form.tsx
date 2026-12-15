'use client'

import { useState } from 'react'
import type { AiSettings } from '@/types/preferences'
import { resolveAiSettings } from '@/lib/ai-settings'

/**
 * Settings → AI & Automation.
 *
 * Precedence: `aiSettings.enabled` is the single master switch. CSV mapping
 * validation requires `aiSettings.csvMappingValidation` too; rule suggestions
 * keep the existing `aiRuleSuggestions` opt-in as a sub-toggle. Missing
 * preferences default to ON for CSV column help; any stored `false` is
 * respected. Legacy users without `aiSettings` keep an explicit
 * `aiRuleSuggestions: true` opt-in for rule suggestions only.
 */
export function AiFeaturesForm({
  initialAiRuleSuggestions = false,
  initialAiSettings,
}: {
  initialAiRuleSuggestions?: boolean
  initialAiSettings?: AiSettings
}) {
  const effective = resolveAiSettings({ aiSettings: initialAiSettings, aiRuleSuggestions: initialAiRuleSuggestions })
  const [aiEnabled, setAiEnabled] = useState(effective.enabled)
  // Keep the stored CSV consent so re-enabling the master restores it; absent → ON.
  const [csvMappingValidation, setCsvMappingValidation] = useState(
    initialAiSettings ? initialAiSettings.csvMappingValidation !== false : true,
  )
  const [ruleSuggestions, setRuleSuggestions] = useState(effective.ruleSuggestions)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save(patch: Record<string, unknown>, revert: () => void) {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      if (!res.ok) {
        revert()
        setError('Failed to save — try again')
      }
    } catch {
      revert()
      setError('Failed to save — try again')
    } finally {
      setSaving(false)
    }
  }

  function toggleMaster(next: boolean) {
    const prev = aiEnabled
    setAiEnabled(next) // optimistic
    void save(
      { aiSettings: { enabled: next, csvMappingValidation } },
      () => setAiEnabled(prev),
    )
  }

  function toggleCsv(next: boolean) {
    const prev = csvMappingValidation
    setCsvMappingValidation(next)
    void save(
      { aiSettings: { enabled: aiEnabled, csvMappingValidation: next } },
      () => setCsvMappingValidation(prev),
    )
  }

  function toggleRuleSuggestions(next: boolean) {
    const prev = ruleSuggestions
    setRuleSuggestions(next)
    void save(
      {
        aiSettings: { enabled: aiEnabled, csvMappingValidation },
        aiRuleSuggestions: next,
      },
      () => setRuleSuggestions(prev),
    )
  }

  return (
    <div id="ai-features" className="rounded-lg border bg-white mt-4">
      <div className="px-4 py-2.5 border-b bg-muted/30 rounded-t-lg">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-800">AI &amp; Automation</p>
      </div>
      <div className="px-4 py-3 space-y-3">
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={aiEnabled}
            disabled={saving}
            onChange={(e) => toggleMaster(e.target.checked)}
            className="mt-0.5 cursor-pointer disabled:opacity-50"
          />
          <span>
            <span className="block text-xs font-medium">Enable AI features</span>
            <span className="block text-[11px] text-muted-foreground mt-0.5">
              Master switch for AI-assisted features below. CSV column help is on by default.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2.5 cursor-pointer pl-5">
          <input
            type="checkbox"
            checked={aiEnabled && csvMappingValidation}
            disabled={saving || !aiEnabled}
            onChange={(e) => toggleCsv(e.target.checked)}
            className="mt-0.5 cursor-pointer disabled:opacity-50"
          />
          <span>
            <span className="block text-xs font-medium">CSV column mapping validation</span>
            <span className="block text-[11px] text-muted-foreground mt-0.5">
              Send column headers and up to 20 CSV sample rows to OpenRouter to suggest column mappings. On by default for CSV uploads — turn off here or on Upload. Manual mapping always works.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2.5 cursor-pointer pl-5">
          <input
            type="checkbox"
            checked={aiEnabled && ruleSuggestions}
            disabled={saving || !aiEnabled}
            onChange={(e) => toggleRuleSuggestions(e.target.checked)}
            className="mt-0.5 cursor-pointer disabled:opacity-50"
          />
          <span>
            <span className="block text-xs font-medium">Rule suggestions</span>
            <span className="block text-[11px] text-muted-foreground mt-0.5">
              Suggest categorization rules from my edits and imports. Every suggestion requires explicit approval.
            </span>
          </span>
        </label>
        {error && <p className="text-[11px] text-red-600 mt-1.5" role="alert">{error}</p>}
      </div>
    </div>
  )
}
