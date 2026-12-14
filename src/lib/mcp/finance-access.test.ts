import { afterEach, describe, expect, it } from 'vitest'
import { canUseFinance, FINANCE_READ, FINANCE_WRITE } from './finance-access'

const originalFlag = process.env.MCP_DIRECT_APPROVAL_ENABLED

afterEach(() => {
  if (originalFlag === undefined) delete process.env.MCP_DIRECT_APPROVAL_ENABLED
  else process.env.MCP_DIRECT_APPROVAL_ENABLED = originalFlag
})

describe('canUseFinance (T10)', () => {
  it('allows read with a finance:read grant for owners', () => {
    expect(canUseFinance([FINANCE_READ], false, 'owner')).toBe(true)
  })

  it('denies read or write for tenant roles regardless of grants', () => {
    expect(canUseFinance([FINANCE_READ], false, 'tenant')).toBe(false)
    expect(canUseFinance([FINANCE_READ, FINANCE_WRITE], true, 'tenant')).toBe(false)
  })

  it('denies calls with a revoked/empty grant', () => {
    expect(canUseFinance([], false, 'owner')).toBe(false)
    expect(canUseFinance(['other:scope'], false, 'owner')).toBe(false)
  })

  it('requires finance:write for write operations (read-only grant cannot write)', () => {
    expect(canUseFinance([FINANCE_READ], true, 'owner')).toBe(false)
    expect(canUseFinance([FINANCE_READ, FINANCE_WRITE], true, 'owner')).toBe(true)
  })
})

describe('MCP direct approval flag default', () => {
  it('is disabled unless MCP_DIRECT_APPROVAL_ENABLED=1', async () => {
    const { mcpDirectApprovalEnabled } = await import('./finance-access')
    delete process.env.MCP_DIRECT_APPROVAL_ENABLED
    expect(mcpDirectApprovalEnabled()).toBe(false)
    process.env.MCP_DIRECT_APPROVAL_ENABLED = 'true'
    expect(mcpDirectApprovalEnabled()).toBe(false)
    process.env.MCP_DIRECT_APPROVAL_ENABLED = '1'
    expect(mcpDirectApprovalEnabled()).toBe(true)
  })
})
