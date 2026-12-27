import { describe, expect, it } from 'vitest'
import type { Account } from './new-account-form'
import {
  accountOptionLabels,
  activeAccountDestinations,
  isAccountArchivedError,
  resolveActiveAccountId,
  staleSelectionMessage,
} from './account-destinations'

function account(overrides: Partial<Account> & Pick<Account, 'id'>): Account {
  return {
    name: 'Checking',
    currency: 'USD',
    type: 'CHECKING',
    archivedAt: null,
    institution: { name: 'Chase' },
    ...overrides,
  }
}

const ACTIVE = account({ id: 'acc-active' })
const ARCHIVED = account({ id: 'acc-archived', archivedAt: '2026-01-05T09:00:00.000Z' })
const DESTINATIONS = [ACTIVE, ARCHIVED]

describe('activeAccountDestinations', () => {
  it('keeps active accounts and drops archived ones', () => {
    expect(activeAccountDestinations(DESTINATIONS)).toEqual([ACTIVE])
  })

  it('treats a missing archivedAt as active (older payloads) and a Date as archived', () => {
    const legacy = account({ id: 'acc-legacy', archivedAt: undefined })
    const archivedByDate = account({ id: 'acc-dated', archivedAt: new Date('2026-01-05T09:00:00.000Z') })
    expect(activeAccountDestinations([legacy, archivedByDate]).map((a) => a.id)).toEqual(['acc-legacy'])
  })
})

describe('resolveActiveAccountId', () => {
  it('keeps a still-active selection', () => {
    expect(resolveActiveAccountId('acc-active', DESTINATIONS)).toBe('acc-active')
  })

  it('clears an archived selection instead of substituting another account', () => {
    expect(resolveActiveAccountId('acc-archived', DESTINATIONS)).toBeNull()
  })

  it('clears an unknown selection even when exactly one active account remains', () => {
    expect(resolveActiveAccountId('acc-gone', [ACTIVE])).toBeNull()
    expect(resolveActiveAccountId('acc-gone', DESTINATIONS)).toBeNull()
  })

  it('leaves an empty selection empty', () => {
    expect(resolveActiveAccountId(null, DESTINATIONS)).toBeNull()
    expect(resolveActiveAccountId(undefined, DESTINATIONS)).toBeNull()
    expect(resolveActiveAccountId('', DESTINATIONS)).toBeNull()
  })
})

describe('accountOptionLabels', () => {
  it('leaves distinct accounts on the plain name · institution · currency label', () => {
    const labels = accountOptionLabels([
      ACTIVE,
      account({ id: 'acc-other', name: 'Rainy day', institution: { name: 'Example Bank' }, currency: 'EUR' }),
    ])
    expect(labels.get('acc-active')).toBe('Checking · Chase · USD')
    expect(labels.get('acc-other')).toBe('Rainy day · Example Bank · EUR')
  })

  it('does not need a reference when institution or currency already distinguishes duplicates', () => {
    const labels = accountOptionLabels([
      ACTIVE,
      account({ id: 'acc-eur', currency: 'EUR' }),
    ])
    expect(labels.get('acc-active')).toBe('Checking · Chase · USD')
    expect(labels.get('acc-eur')).toBe('Checking · Chase · EUR')
  })

  it('shows the owner hint in the label so lookalikes differ without an id reference', () => {
    const labels = accountOptionLabels([
      account({ id: 'acc-a', bankAccountHint: '4321' }),
      account({ id: 'acc-b', bankAccountHint: '9876' }),
    ])
    expect(labels.get('acc-a')).toBe('Checking · Chase · USD · 4321')
    expect(labels.get('acc-b')).toBe('Checking · Chase · USD · 9876')
  })

  it('disambiguates lookalike duplicates by type and short reference', () => {
    const labels = accountOptionLabels([
      account({ id: 'acc-checking-111111' }),
      account({ id: 'acc-savings-222222', type: 'SAVINGS' }),
    ])
    expect(labels.get('acc-checking-111111')).toBe('Checking · Chase · USD · Checking · ref 111111')
    expect(labels.get('acc-savings-222222')).toBe('Checking · Chase · USD · Savings · ref 222222')
  })

  it('escalates to the full id when type and short reference still collide', () => {
    const labels = accountOptionLabels([
      account({ id: 'aaaaaaaa-checking' }),
      account({ id: 'bbbbbbbb-checking' }),
    ])
    // Both ids end in the same 6 chars, so the short ref cannot tell them apart.
    expect(labels.get('aaaaaaaa-checking')).toBe('Checking · Chase · USD · Checking · ref ecking (aaaaaaaa-checking)')
    expect(labels.get('bbbbbbbb-checking')).toBe('Checking · Chase · USD · Checking · ref ecking (bbbbbbbb-checking)')
    expect(new Set(labels.values()).size).toBe(2)
  })
})

describe('isAccountArchivedError', () => {
  it('recognises the 409 response with top-level code ACCOUNT_ARCHIVED', () => {
    expect(isAccountArchivedError(409, {
      data: null,
      error: 'Restore this account in Bank Accounts first.',
      code: 'ACCOUNT_ARCHIVED',
    })).toBe(true)
  })

  it('rejects other statuses, other codes, and code-less bodies', () => {
    expect(isAccountArchivedError(200, { code: 'ACCOUNT_ARCHIVED' })).toBe(false)
    expect(isAccountArchivedError(409, { error: 'Stale preview', code: 'STALE_PREVIEW' })).toBe(false)
    expect(isAccountArchivedError(409, { error: 'Restore this account in Bank Accounts first.' })).toBe(false)
    expect(isAccountArchivedError(409, { meta: { code: 'ACCOUNT_ARCHIVED' } })).toBe(false)
    expect(isAccountArchivedError(409, null)).toBe(false)
    expect(isAccountArchivedError(409, 'ACCOUNT_ARCHIVED')).toBe(false)
  })
})

describe('staleSelectionMessage', () => {
  it('explains a stale deep link when no account is selected', () => {
    const message = staleSelectionMessage({ accountId: null, deepLinkStale: true })
    expect(message).toContain('linked from elsewhere')
    expect(message).toContain('no longer available')
    expect(message).toContain('not picked a replacement')
  })

  it('stays hidden once the owner chooses an account', () => {
    expect(staleSelectionMessage({ accountId: 'acc-1', deepLinkStale: true })).toBeNull()
    expect(staleSelectionMessage({ accountId: 'acc-1', profileAccountStale: true })).toBeNull()
  })

  it('prefers the saved-profile explanation and falls back to a cleared selection', () => {
    expect(staleSelectionMessage({ accountId: null, profileAccountStale: true, deepLinkStale: true }))
      .toContain('saved for this file format')
    expect(staleSelectionMessage({ accountId: null, clearedSelection: true }))
      .toContain('previously selected account')
    expect(staleSelectionMessage({ accountId: null })).toBeNull()
  })
})
