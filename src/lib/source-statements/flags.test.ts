import { afterEach, describe, expect, it, vi } from 'vitest'
import { sourceStatementCheckEnabled } from './flags'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('SOURCE_STATEMENT_CHECK_ENABLED (default off)', () => {
  it('is off when the variable is absent', () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', undefined)
    expect(sourceStatementCheckEnabled()).toBe(false)
  })

  it.each(['0', 'true', '', 'yes', '1 '])('is off for value %j', (value) => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', value)
    expect(sourceStatementCheckEnabled()).toBe(false)
  })

  it('is on only for exactly "1"', () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
    expect(sourceStatementCheckEnabled()).toBe(true)
  })
})
