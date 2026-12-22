import { expect, it } from 'vitest'
import { attributionProposalInput, normalizeAttributionRequest, normalizeRequest, proposalInput } from './ledger-change-sets/policy'
import { previewInput } from './property-changes/policy'

const requestId = '27b497ec-a65f-4ce5-9114-554132fa0066'

it('preserves reviewed ledger request hashes and distinguishes omission from clearing', () => {
  const request = (changes: object) => normalizeRequest(proposalInput.parse({ requestId, transactionIds: ['t'], changes }))
  expect(request({ workspaceId: 'p' })).toEqual(request({ projectId: 'p' }))
  expect(request({ categoryId: 'c', workspaceId: null }).requestHash).not.toBe(request({ categoryId: 'c' }).requestHash)
  expect(() => request({ projectId: null, workspaceId: 'p' })).toThrow(/Conflicting/)
})

it('keeps attribution request identity across retries with different spellings', () => {
  const request = (target: object) => normalizeAttributionRequest(attributionProposalInput.parse({
    requestId, year: 2026, assignments: [{ transactionId: 't', ...target }],
  }))
  expect(request({ targetWorkspaceId: 'p' })).toEqual(request({ targetProjectId: 'p' }))
  expect(() => request({})).toThrow()
  expect(() => request({ targetProjectId: 'p', targetWorkspaceId: 'q' })).toThrow(/Conflicting/)
})

it('requires a deliberate project choice on property previews', () => {
  const parse = (fields: object) => previewInput.parse({ transactionId: 't', ...fields })
  expect(parse({ workspaceId: null })).toEqual({ transactionId: 't', projectId: null })
  expect(() => parse({})).toThrow()
  expect(() => parse({ workspaceId: null, projectId: 'p' })).toThrow(/Conflicting/)
})
