import type { BusinessType } from '@/lib/business-type'

/**
 * Stage C C6 · Goal-led onboarding (HA-C5).
 *
 * Choosing a goal only records a starting-point hint in
 * `UserPreference.data.onboardingGoal` and deep-links the owner to the
 * surface that does the work. It never re-runs business-type setup, never
 * reseeds categories, and never moves rules or assignments:
 * - business type stays as saved (`UserPreference.businessType`),
 * - categories, rules and assignments stay exactly as seeded/provisioned,
 * - `onboardingStep` is untouched (goal choice is not an onboarding step).
 */

export const GOAL_IDS = ['check-rent', 'follow-up-invoice', 'understand-spending', 'prepare-taxes'] as const

export type OnboardingGoalId = (typeof GOAL_IDS)[number]

export interface OnboardingGoal {
  id: OnboardingGoalId
  title: string
  description: string
  /** Deep link into the existing flow — no new /onboarding route. */
  href: string
}

const CHECK_RENT: OnboardingGoal = {
  id: 'check-rent',
  title: 'Check rent',
  description: 'See which rent arrived and which needs a decision in Review.',
  href: '/review?start=1',
}

const FOLLOW_UP_INVOICE: OnboardingGoal = {
  id: 'follow-up-invoice',
  title: 'Follow up on an invoice',
  description: 'Open your Client Hub and draft a reminder for what is outstanding.',
  href: '/studio',
}

const UNDERSTAND_SPENDING: OnboardingGoal = {
  id: 'understand-spending',
  title: 'Understand spending',
  description: 'See per-currency spending in Review, separated from transfers and loan principal.',
  href: '/review?start=1',
}

const PREPARE_TAXES: OnboardingGoal = {
  id: 'prepare-taxes',
  title: 'Prepare taxes',
  description: 'See tax-year progress and what is still missing in the Tax Hub.',
  href: '/tax',
}

/** Goals offered for the saved business type. Tax prep is offered for every type. */
export function goalsForBusinessType(businessType: BusinessType): OnboardingGoal[] {
  if (businessType === 'property') return [CHECK_RENT, PREPARE_TAXES]
  if (businessType === 'freelance') return [FOLLOW_UP_INVOICE, PREPARE_TAXES]
  return [UNDERSTAND_SPENDING, PREPARE_TAXES]
}

export function isOnboardingGoalId(value: unknown): value is OnboardingGoalId {
  return typeof value === 'string' && (GOAL_IDS as readonly string[]).includes(value)
}

/** Goal ids known for validation. Per-type filtering is a UI concern. */
export function isValidOnboardingGoal(value: unknown): boolean {
  return isOnboardingGoalId(value)
}
