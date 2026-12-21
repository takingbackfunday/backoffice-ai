import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/period-locks/guard', () => ({ lockedThrough: vi.fn(async () => null) }))
vi.mock('@/lib/llm/provider-adapter', () => ({ getLlmProvider: vi.fn() }))
vi.mock('./usage', () => ({ recordAgentUsage: vi.fn() }))

import { RULES_AGENT_SYSTEM_PROMPT } from './run-rules-agent'

describe('RULES_AGENT_SYSTEM_PROMPT project naming', () => {
  it('instructs the LLM with the canonical projectName', () => {
    expect(RULES_AGENT_SYSTEM_PROMPT).toContain('projectName MUST be copied VERBATIM from the AVAILABLE PROJECTS list')
    expect(RULES_AGENT_SYSTEM_PROMPT).toContain('Only set projectName when')
    expect(RULES_AGENT_SYSTEM_PROMPT).toContain('Set projectName from the "project" field shown')
  })

  it('does not instruct the legacy workspaceName spelling', () => {
    expect(RULES_AGENT_SYSTEM_PROMPT).not.toContain('workspaceName')
  })
})
