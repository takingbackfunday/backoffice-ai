import { describe, expect, it } from 'vitest'
import { toDrafts, toPayload } from './split-section'

describe('allocation draft/payload project assignment', () => {
  it('reads a stored legacy-only allocation line into the canonical draft field', () => {
    const draft = toDrafts({ amountCents: 12_345, treatment: 'expense', workspaceId: 'prop-1' })
    expect(draft.projectId).toBe('prop-1')
  })

  it('reads canonical projectId first, preserving explicit null over legacy', () => {
    expect(toDrafts({ amountCents: 100, treatment: 'expense', projectId: 'p1', workspaceId: 'p1' }).projectId).toBe('p1')
    expect(toDrafts({ amountCents: 100, treatment: 'expense', projectId: null, workspaceId: 'legacy-1' }).projectId).toBe('')
  })

  it('sends canonical projectId only on outgoing payloads', () => {
    const payload = toPayload({
      amount: '123.45', treatment: 'expense', projectId: 'prop-1', depositRef: '', filingOwner: '',
    })
    expect(payload.projectId).toBe('prop-1')
    expect(payload).not.toHaveProperty('workspaceId')
  })

  it('preserves an explicit null when the assignment is cleared (edit clears, not omitted)', () => {
    const payload = toPayload({
      amount: '10.00', treatment: 'unresolved', projectId: '', depositRef: '', filingOwner: '',
    })
    expect(payload).toHaveProperty('projectId', null)
  })
})
