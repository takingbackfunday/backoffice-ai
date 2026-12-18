'use client'

import { useState } from 'react'
import type { BusinessType } from '@/lib/business-type'
import { goalsForBusinessType, type OnboardingGoal } from '@/lib/onboarding/goals'

interface Props {
  businessType: BusinessType
  /** Called after the goal hint is saved (or skipped). The parent continues the existing flow. */
  onDone: (redirectTo: string) => void
  /** Redirect used when the owner skips (from `POST /api/setup/business-type`). */
  redirectTo: string
}

/**
 * Stage C C6 goal-led onboarding (HA-C5).
 *
 * Rendered inside `BusinessTypePicker` after business-type setup succeeds,
 * never as a new route. Picking a goal persists only
 * `UserPreference.data.onboardingGoal` (via `POST /api/preferences`) and
 * deep-links into the existing surface that does the work. Categories,
 * rules, assignments and `onboardingStep` are untouched. No voice input
 * (Stage D ban).
 */
export function GoalPicker({ businessType, onDone, redirectTo }: Props) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const goals: OnboardingGoal[] = goalsForBusinessType(businessType)

  async function persistGoal(goal: OnboardingGoal | null) {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(goal ? { onboardingGoal: goal.id } : {}),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || json?.error) {
        setError(json?.error ?? 'Could not save your goal. You can continue without it.')
        onDone(redirectTo)
        return
      }
      onDone(goal ? goal.href : redirectTo)
    } catch {
      setError('Could not save your goal. You can continue without it.')
      onDone(redirectTo)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="goal-picker-title" className="mx-auto max-w-2xl py-12">
      <div className="mb-8 text-center">
        <h2 id="goal-picker-title" className="mb-2 text-xl font-semibold">What do you want help with first?</h2>
        <p className="text-sm text-muted-foreground">
          Pick one starting point. Your type, categories, rules and assignments stay exactly as set up.
        </p>
      </div>

      <div className="flex flex-col gap-3 mb-8" role="list">
        {goals.map((goal) => (
          <button
            key={goal.id}
            type="button"
            role="listitem"
            onClick={() => void persistGoal(goal)}
            disabled={saving}
            className="min-h-[44px] rounded-lg border-2 border-transparent bg-muted/40 p-4 text-left transition-all hover:bg-muted disabled:opacity-50"
          >
            <p className="text-sm font-medium">{goal.title}</p>
            <p className="mt-1 text-sm text-muted-foreground">{goal.description}</p>
          </button>
        ))}
      </div>

      {error && <p role="alert" className="mb-4 text-center text-sm text-red-600">{error}</p>}

      <div className="flex justify-center">
        <button
          type="button"
          onClick={() => void persistGoal(null)}
          disabled={saving}
          className="min-h-[44px] rounded-md px-6 py-2.5 text-sm font-medium text-[#534AB7] underline-offset-2 hover:underline disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Skip for now'}
        </button>
      </div>
    </section>
  )
}
