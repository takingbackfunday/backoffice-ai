import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveAppOrigin, withAppUrl } from './app-url'

afterEach(() => vi.unstubAllEnvs())

describe('resolveAppOrigin / withAppUrl', () => {
  it('prefers NEXT_PUBLIC_APP_URL over MCP_RESOURCE_URL', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://backoffice.example/app')
    vi.stubEnv('MCP_RESOURCE_URL', 'https://mcp.example/mcp')
    expect(resolveAppOrigin()).toBe('https://backoffice.example')
    expect(withAppUrl('/api/finance/accountant-export?x=1')).toBe('https://backoffice.example/api/finance/accountant-export?x=1')
  })

  it('falls back to the MCP_RESOURCE_URL origin', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    vi.stubEnv('MCP_RESOURCE_URL', 'https://backoffice.cv/mcp')
    expect(withAppUrl('/transactions')).toBe('https://backoffice.cv/transactions')
  })

  it('returns undefined for missing/invalid origins and non-relative paths', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    vi.stubEnv('MCP_RESOURCE_URL', '')
    expect(resolveAppOrigin()).toBeNull()
    expect(withAppUrl('/transactions')).toBeUndefined()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'not a url')
    expect(withAppUrl('/transactions')).toBeUndefined()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'ftp://example.com')
    expect(withAppUrl('/transactions')).toBeUndefined()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://backoffice.example')
    expect(withAppUrl('https://evil.example/x')).toBeUndefined()
  })
})
