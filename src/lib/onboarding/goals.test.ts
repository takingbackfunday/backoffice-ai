import { describe, expect, it } from 'vitest'
import { goalsForBusinessType, isValidOnboardingGoal, GOAL_IDS } from './goals'

// T25 (goal half): goal-led onboarding offers per-type goals and preserves
// the saved business type, categories, rules and assignments — the goal
// module only deep-links; it never reseeds or reassigns.
describe('T25 goal-led onboarding (HA-C5)', () => {
  it('offers Check rent only for Property, invoice follow-up only for Freelance, spending only for Personal, plus tax prep for all', () => {
    expect(goalsForBusinessType('property').map(g => g.id)).toEqual(['check-rent', 'prepare-taxes'])
    expect(goalsForBusinessType('freelance').map(g => g.id)).toEqual(['follow-up-invoice', 'prepare-taxes'])
    expect(goalsForBusinessType('personal').map(g => g.id)).toEqual(['understand-spending', 'prepare-taxes'])
  })

  it('deep-links into existing surfaces only — no new /onboarding route', () => {
    for (const type of ['property', 'freelance', 'personal'] as const) {
      for (const goal of goalsForBusinessType(type)) {
        expect(goal.href.startsWith('/')).toBe(true)
        expect(goal.href.startsWith('/onboarding')).toBe(false)
        expect(goal.title.trim().length).toBeGreaterThan(0)
      }
    }
    expect(goalsForBusinessType('property')[0].href).toBe('/review?start=1')
    expect(goalsForBusinessType('freelance')[0].href).toBe('/studio')
    expect(goalsForBusinessType('personal')[0].href).toBe('/review?start=1')
    expect(goalsForBusinessType('property').at(-1)?.href).toBe('/tax')
  })

  it('validates goal ids strictly (preferences guard)', () => {
    for (const id of GOAL_IDS) expect(isValidOnboardingGoal(id)).toBe(true)
    expect(isValidOnboardingGoal('check-rent ')).toBe(false)
    expect(isValidOnboardingGoal('CHECK-RENT')).toBe(false)
    expect(isValidOnboardingGoal('')).toBe(false)
    expect(isValidOnboardingGoal(null)).toBe(false)
    expect(isValidOnboardingGoal(undefined)).toBe(false)
    expect(isValidOnboardingGoal(42)).toBe(false)
  })
})
