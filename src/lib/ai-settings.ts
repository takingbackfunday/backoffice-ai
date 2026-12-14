import type { UserPreferenceData } from '@/types/preferences'

export interface EffectiveAiSettings {
  /** Master AI switch. */
  enabled: boolean
  /** Effective CSV mapping validation consent (requires master enabled). */
  csvMappingValidation: boolean
  /** Effective rule-suggestions opt-in (requires master enabled). */
  ruleSuggestions: boolean
}

export const DEFAULT_AI_SETTINGS: EffectiveAiSettings = {
  enabled: false,
  csvMappingValidation: false,
  ruleSuggestions: false,
}

/**
 * Reconcile `aiSettings` with the existing `aiRuleSuggestions` opt-in:
 *
 * - When `aiSettings` is present, it is authoritative: `enabled` is the single
 *   master switch, and both `csvMappingValidation` and `aiRuleSuggestions`
 *   require the master to be on.
 * - When `aiSettings` is absent (legacy users), an explicit
 *   `aiRuleSuggestions: true` keeps working as the rule-suggestions opt-in;
 *   CSV mapping validation is new and stays off until explicitly enabled.
 * - Missing/false values default to OFF for new and existing users.
 */
export function resolveAiSettings(prefs: UserPreferenceData | null | undefined): EffectiveAiSettings {
  const explicit = prefs?.aiSettings
  if (explicit && typeof explicit === 'object') {
    const enabled = explicit.enabled === true
    return {
      enabled,
      csvMappingValidation: enabled && explicit.csvMappingValidation === true,
      ruleSuggestions: enabled && prefs?.aiRuleSuggestions === true,
    }
  }

  const legacyRuleSuggestions = prefs?.aiRuleSuggestions === true
  return {
    enabled: legacyRuleSuggestions,
    csvMappingValidation: false,
    ruleSuggestions: legacyRuleSuggestions,
  }
}

/** True only when both the AI master switch and CSV validation consent are on. */
export function shouldValidateCsvMappingWithAi(prefs: UserPreferenceData | null | undefined): boolean {
  const settings = resolveAiSettings(prefs)
  return settings.enabled && settings.csvMappingValidation
}
