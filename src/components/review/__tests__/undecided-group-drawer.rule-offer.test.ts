import { describe, expect, it } from 'vitest'
import { pendingRuleOfferKeyword } from '../undecided-group-drawer'

describe('pendingRuleOfferKeyword', () => {
  it('returns the keyword only for a pending stored offer', () => {
    expect(pendingRuleOfferKeyword({ ruleOffer: { status: 'pending', keyword: 'Bright Cleaning' } })).toBe('Bright Cleaning')
  })

  it('returns null when the server stored no pending offer', () => {
    expect(pendingRuleOfferKeyword({})).toBeNull()
    expect(pendingRuleOfferKeyword({ ruleOffer: { status: 'declined', keyword: 'Bright Cleaning' } })).toBeNull()
    expect(pendingRuleOfferKeyword({ ruleOffer: { status: 'saved', keyword: 'Bright Cleaning' } })).toBeNull()
    expect(pendingRuleOfferKeyword({ ruleOffer: { status: 'pending' } })).toBeNull()
    expect(pendingRuleOfferKeyword({ ruleOffer: { status: 'pending', keyword: '   ' } })).toBeNull()
    expect(pendingRuleOfferKeyword({ ruleOffer: { status: 'pending', keyword: 42 } })).toBeNull()
    expect(pendingRuleOfferKeyword({ ruleOffer: 'pending' })).toBeNull()
    expect(pendingRuleOfferKeyword({ ruleOffer: null })).toBeNull()
  })

  it('returns null for malformed afterState shapes', () => {
    expect(pendingRuleOfferKeyword(undefined)).toBeNull()
    expect(pendingRuleOfferKeyword(null)).toBeNull()
    expect(pendingRuleOfferKeyword('afterState')).toBeNull()
    expect(pendingRuleOfferKeyword([{ ruleOffer: { status: 'pending', keyword: 'Bright Cleaning' } }])).toBeNull()
  })
})
