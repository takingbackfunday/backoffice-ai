import { describe, expect, it } from 'vitest'
import { DEFAULT_AI_SETTINGS, resolveAiSettings, shouldValidateCsvMappingWithAi } from '@/lib/ai-settings'

describe('AI settings precedence (T14)', () => {
  it('defaults all AI features off for new/empty preferences', () => {
    expect(resolveAiSettings(undefined)).toEqual(DEFAULT_AI_SETTINGS)
    expect(resolveAiSettings({})).toEqual(DEFAULT_AI_SETTINGS)
    expect(resolveAiSettings({ aiSettings: { enabled: false, csvMappingValidation: true } })).toEqual({
      enabled: false,
      csvMappingValidation: false,
      ruleSuggestions: false,
    })
    expect(shouldValidateCsvMappingWithAi({})).toBe(false)
  })

  it('requires the master switch plus CSV consent for CSV AI validation', () => {
    const prefs = { aiSettings: { enabled: true, csvMappingValidation: true } }
    expect(shouldValidateCsvMappingWithAi(prefs)).toBe(true)
    expect(shouldValidateCsvMappingWithAi({ aiSettings: { enabled: true, csvMappingValidation: false } })).toBe(false)
    expect(shouldValidateCsvMappingWithAi({ aiSettings: { enabled: false, csvMappingValidation: true } })).toBe(false)
  })

  it('gates rule suggestions behind master + aiRuleSuggestions when aiSettings is present', () => {
    expect(resolveAiSettings({
      aiSettings: { enabled: true, csvMappingValidation: false },
      aiRuleSuggestions: true,
    }).ruleSuggestions).toBe(true)
    expect(resolveAiSettings({
      aiSettings: { enabled: false, csvMappingValidation: false },
      aiRuleSuggestions: true,
    }).ruleSuggestions).toBe(false)
    expect(resolveAiSettings({
      aiSettings: { enabled: true, csvMappingValidation: false },
      aiRuleSuggestions: false,
    }).ruleSuggestions).toBe(false)
  })

  it('keeps legacy explicit aiRuleSuggestions opt-in when aiSettings is absent, CSV stays off', () => {
    expect(resolveAiSettings({ aiRuleSuggestions: true })).toEqual({
      enabled: true,
      csvMappingValidation: false,
      ruleSuggestions: true,
    })
    expect(resolveAiSettings({ aiRuleSuggestions: false })).toEqual(DEFAULT_AI_SETTINGS)
  })
})
