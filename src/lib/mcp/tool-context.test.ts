import { describe, expect, it } from 'vitest'
import { FinanceInputError } from './finance-data'
import { requireVerifiedOAuthClientId, UNVERIFIED_CLIENT_MESSAGE, verifiedOAuthClientId } from './tool-context'

describe('verifiedOAuthClientId', () => {
  it('extracts the client id from verified auth info', () => {
    expect(verifiedOAuthClientId({ clientId: 'client_123' })).toBe('client_123')
  })

  it('trims surrounding whitespace', () => {
    expect(verifiedOAuthClientId({ clientId: '  client_123  ' })).toBe('client_123')
  })

  it.each([
    ['undefined auth info', undefined],
    ['null auth info', null],
    ['missing clientId', {}],
    ['empty clientId', { clientId: '' }],
    ['blank clientId', { clientId: '   ' }],
    ['null clientId', { clientId: null }],
    ['non-string clientId', { clientId: 42 }],
  ] as const)('returns null for %s', (_label, authInfo) => {
    expect(verifiedOAuthClientId(authInfo)).toBeNull()
  })

  it('never derives identity from self-declared clientInfo name/version', () => {
    const authInfo: Record<string, unknown> = { clientInfo: { name: 'Some Client', version: '1.2.3' } }
    expect(verifiedOAuthClientId(authInfo)).toBeNull()
    expect(verifiedOAuthClientId({ ...authInfo, clientId: '' })).toBeNull()
  })
})

describe('requireVerifiedOAuthClientId', () => {
  it('returns the verified oauthClientId', () => {
    expect(requireVerifiedOAuthClientId({ oauthClientId: 'client_123' })).toBe('client_123')
  })

  it('trims the returned id', () => {
    expect(requireVerifiedOAuthClientId({ oauthClientId: '  client_123  ' })).toBe('client_123')
  })

  it('falls back to the clientId alias only when oauthClientId is absent', () => {
    expect(requireVerifiedOAuthClientId({ clientId: 'client_123' })).toBe('client_123')
    expect(requireVerifiedOAuthClientId({ oauthClientId: null, clientId: 'client_123' })).toBe('client_123')
    // The canonical field wins when both are present.
    expect(requireVerifiedOAuthClientId({ oauthClientId: 'client_a', clientId: 'client_b' })).toBe('client_a')
  })

  it.each([
    ['no client fields', {}],
    ['null oauthClientId', { oauthClientId: null }],
    ['empty oauthClientId', { oauthClientId: '' }],
    ['blank oauthClientId', { oauthClientId: '   ' }],
    ['empty clientId alias', { clientId: '' }],
    ['blank canonical does not fall back to the alias', { oauthClientId: '  ', clientId: 'client_123' }],
  ] as const)('fails closed with the SDD message for %s', (_label, toolContext) => {
    expect(() => requireVerifiedOAuthClientId(toolContext)).toThrowError(FinanceInputError)
    expect(() => requireVerifiedOAuthClientId(toolContext)).toThrowError(UNVERIFIED_CLIENT_MESSAGE)
    expect(UNVERIFIED_CLIENT_MESSAGE).toBe('Could not verify the connecting client. Reconnect and try again.')
  })

  it('composes with extraction the way the registrar builds the context', () => {
    const oauthClientId = verifiedOAuthClientId({ clientId: 'client_123' })
    expect(requireVerifiedOAuthClientId({ oauthClientId, clientId: oauthClientId })).toBe('client_123')

    const missing = verifiedOAuthClientId({ clientId: '' })
    expect(() => requireVerifiedOAuthClientId({ oauthClientId: missing, clientId: missing }))
      .toThrowError(UNVERIFIED_CLIENT_MESSAGE)
  })
})
