import type { AiSettings, UserPreferenceData } from '@/types/preferences'

export interface EffectiveAiSettings {
  /** Master AI switch. */
  enabled: boolean
  /** Effective CSV mapping validation consent (requires master enabled). */
  csvMappingValidation: boolean
  /** Effective rule-suggestions opt-in (requires master enabled). */
  ruleSuggestions: boolean
}

/**
 * CSV column help is ON by default for users with no stored preference.
 * Rule suggestions stay explicit opt-in. Stored `false` is always respected.
 */
export const DEFAULT_AI_SETTINGS: EffectiveAiSettings = {
  enabled: true,
  csvMappingValidation: true,
  ruleSuggestions: false,
}

/**
 * Reconcile `aiSettings` with the existing `aiRuleSuggestions` opt-in:
 *
 * - When `aiSettings` is present, it is authoritative: `enabled` is the single
 *   master switch, and both `csvMappingValidation` and `aiRuleSuggestions`
 *   require the master to be on. Missing booleans default to ON for CSV help;
 *   an explicit `false` (either field) disables it.
 * - When `aiSettings` is absent (legacy users), CSV column help defaults ON,
 *   while an explicit `aiRuleSuggestions: true` keeps working as the
 *   rule-suggestions opt-in (it never turns rule suggestions on by itself).
 */
export function resolveAiSettings(prefs: UserPreferenceData | null | undefined): EffectiveAiSettings {
  const explicit = prefs?.aiSettings
  if (explicit && typeof explicit === 'object') {
    const enabled = explicit.enabled !== false
    return {
      enabled,
      csvMappingValidation: enabled && explicit.csvMappingValidation !== false,
      ruleSuggestions: enabled && prefs?.aiRuleSuggestions === true,
    }
  }

  return {
    enabled: true,
    csvMappingValidation: true,
    ruleSuggestions: prefs?.aiRuleSuggestions === true,
  }
}

/** True only when CSV column help is effectively on. */
export function shouldValidateCsvMappingWithAi(prefs: UserPreferenceData | null | undefined): boolean {
  const settings = resolveAiSettings(prefs)
  return settings.enabled && settings.csvMappingValidation
}

/**
 * Preference patch written by a CSV column-help toggle.
 * Turning ON also enables the master switch; turning OFF preserves the master
 * switch and only clears the CSV consent.
 */
export function aiColumnHelpPatch(current: EffectiveAiSettings | null, next: boolean): AiSettings {
  if (next) return { enabled: true, csvMappingValidation: true }
  return { enabled: current?.enabled ?? true, csvMappingValidation: false }
}
