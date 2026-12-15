import { describe, expect, it } from 'vitest'
import {
  aiColumnHelpPatch,
  DEFAULT_AI_SETTINGS,
  resolveAiSettings,
  shouldValidateCsvMappingWithAi,
} from '@/lib/ai-settings'

describe('AI settings precedence (T14)', () => {
  it('requires one-time consent: CSV column help is OFF when aiSettings is absent while rule suggestions stay OFF', () => {
    expect(resolveAiSettings(undefined)).toEqual(DEFAULT_AI_SETTINGS)
    expect(resolveAiSettings({})).toEqual(DEFAULT_AI_SETTINGS)
    expect(DEFAULT_AI_SETTINGS).toEqual({ enabled: true, csvMappingValidation: false, ruleSuggestions: false })
    expect(shouldValidateCsvMappingWithAi({})).toBe(false)
  })

  it('respects an explicit OFF for the master switch or CSV consent', () => {
    expect(resolveAiSettings({ aiSettings: { enabled: false, csvMappingValidation: true } })).toEqual({
      enabled: false,
      csvMappingValidation: false,
      ruleSuggestions: false,
    })
    expect(shouldValidateCsvMappingWithAi({ aiSettings: { enabled: false, csvMappingValidation: true } })).toBe(false)
    expect(shouldValidateCsvMappingWithAi({ aiSettings: { enabled: true, csvMappingValidation: false } })).toBe(false)
    expect(shouldValidateCsvMappingWithAi({ aiSettings: { enabled: true, csvMappingValidation: true } })).toBe(true)
  })

  it('treats missing booleans inside a stored aiSettings object as ON', () => {
    expect(resolveAiSettings({ aiSettings: {} as never })).toEqual({ enabled: true, csvMappingValidation: true, ruleSuggestions: false })
    expect(shouldValidateCsvMappingWithAi({ aiSettings: { enabled: true } as never })).toBe(true)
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

  it('keeps legacy explicit aiRuleSuggestions opt-in when aiSettings is absent; CSV column help stays OFF until consent', () => {
    expect(resolveAiSettings({ aiRuleSuggestions: true })).toEqual({
      enabled: true,
      csvMappingValidation: false,
      ruleSuggestions: true,
    })
    expect(resolveAiSettings({ aiRuleSuggestions: false })).toEqual(DEFAULT_AI_SETTINGS)
  })
})

describe('Upload AI column-help toggle patch', () => {
  it('turns ON by enabling the master switch and CSV consent', () => {
    expect(aiColumnHelpPatch(null, true)).toEqual({ enabled: true, csvMappingValidation: true })
    expect(aiColumnHelpPatch({ enabled: false, csvMappingValidation: false, ruleSuggestions: false }, true)).toEqual({
      enabled: true,
      csvMappingValidation: true,
    })
  })

  it('turns OFF by clearing CSV consent only and preserves the master switch', () => {
    expect(aiColumnHelpPatch({ enabled: true, csvMappingValidation: true, ruleSuggestions: false }, false)).toEqual({
      enabled: true,
      csvMappingValidation: false,
    })
    expect(aiColumnHelpPatch({ enabled: false, csvMappingValidation: false, ruleSuggestions: false }, false)).toEqual({
      enabled: false,
      csvMappingValidation: false,
    })
  })
})
