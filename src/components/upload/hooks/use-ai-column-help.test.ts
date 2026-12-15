import { describe, expect, it, vi } from 'vitest'
import { loadAiColumnHelpSettings, saveAiColumnHelpSetting } from './use-ai-column-help'

function jsonResponse(data: unknown, ok = true) {
  return { ok, json: async () => data } as unknown as Response
}

describe('AI column help preference helpers', () => {
  it('loads effective settings with CSV column help OFF when preferences are absent (consent required)', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    fetchImpl.mockImplementation(async (input, init) => {
      expect(String(input)).toBe('/api/preferences')
      expect(init?.method).toBe('GET')
      return jsonResponse({ data: {}, error: null })
    })
    const settings = await loadAiColumnHelpSettings(fetchImpl as never)
    expect(settings).toEqual({ enabled: true, csvMappingValidation: false, ruleSuggestions: false })
  })

  it('respects an explicit OFF preference', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({ data: { aiSettings: { enabled: true, csvMappingValidation: false } } }))
    const settings = await loadAiColumnHelpSettings(fetchImpl as never)
    expect(settings.enabled && settings.csvMappingValidation).toBe(false)
  })

  it('fails closed when the preferences request fails', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new Error('network down')
    })
    const settings = await loadAiColumnHelpSettings(fetchImpl as never)
    expect(settings).toEqual({ enabled: false, csvMappingValidation: false, ruleSuggestions: false })
  })

  it('saves ON as master + CSV consent and returns the server effective settings', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    fetchImpl.mockImplementation(async (input, init) => {
      expect(String(input)).toBe('/api/preferences')
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({ aiSettings: { enabled: true, csvMappingValidation: true } })
      return jsonResponse({ data: { aiSettings: { enabled: true, csvMappingValidation: true }, aiRuleSuggestions: false } })
    })
    const saved = await saveAiColumnHelpSetting(
      fetchImpl as never,
      { enabled: false, csvMappingValidation: false, ruleSuggestions: false },
      true,
    )
    expect(saved).toEqual({ enabled: true, csvMappingValidation: true, ruleSuggestions: false })
  })

  it('saves OFF without clearing the master switch, and rejects non-OK responses', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    fetchImpl.mockImplementation(async (input, init) => {
      expect(String(input)).toBe('/api/preferences')
      expect(JSON.parse(String(init?.body))).toEqual({ aiSettings: { enabled: true, csvMappingValidation: false } })
      return jsonResponse({
        data: { aiSettings: { enabled: true, csvMappingValidation: false }, aiRuleSuggestions: true },
      })
    })
    const saved = await saveAiColumnHelpSetting(
      fetchImpl as never,
      { enabled: true, csvMappingValidation: true, ruleSuggestions: true },
      false,
    )
    expect(saved).toEqual({ enabled: true, csvMappingValidation: false, ruleSuggestions: true })

    const failing = vi.fn<typeof fetch>(async () => jsonResponse({}, false))
    await expect(saveAiColumnHelpSetting(failing as never, null, true))
      .rejects.toThrow('Failed to save AI column help')
  })
})
