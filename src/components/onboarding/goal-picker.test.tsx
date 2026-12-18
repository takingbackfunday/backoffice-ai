import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { GoalPicker } from './goal-picker'

// T25 (goal half): the picker offers goals for the saved business type and
// deep-links into existing surfaces. It never changes the saved type.
describe('GoalPicker (T25, HA-C5)', () => {
  it('offers Check rent only for Property', () => {
    const html = renderToStaticMarkup(<GoalPicker businessType="property" redirectTo="/portfolio?onboarding=1" onDone={() => {}} />)
    expect(html).toContain('Check rent')
    expect(html).toContain('Prepare taxes')
    expect(html).not.toContain('Follow up on an invoice')
    expect(html).not.toContain('Understand spending')
    expect(html).toContain('aria-labelledby="goal-picker-title"')
    expect(html).toContain('min-h-[44px]')
    expect(html).toContain('Your type, categories, rules and assignments stay exactly as set up')
  })

  it('offers invoice follow-up only for Freelance and spending only for Personal', () => {
    const freelance = renderToStaticMarkup(<GoalPicker businessType="freelance" redirectTo="/setup/work-profile" onDone={() => {}} />)
    expect(freelance).toContain('Follow up on an invoice')
    expect(freelance).not.toContain('Check rent')

    const personal = renderToStaticMarkup(<GoalPicker businessType="personal" redirectTo="/bank-accounts?onboarding=1" onDone={() => {}} />)
    expect(personal).toContain('Understand spending')
    expect(personal).not.toContain('Check rent')
  })
})
