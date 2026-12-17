'use client'

import { useCallback, useEffect, useState } from 'react'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { SpendingSummarySchema, type SpendingSummary } from '@/lib/domain/review-schemas'

export function useSpendingFx(reviewId: string) {
  const [summary, setSummary] = useState<SpendingSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [target, setTarget] = useState<string | null>(null)

  const load = useCallback(async (nextTarget: string | null) => {
    setLoading(true)
    setError('')
    try {
      const data = await reviewRequest(
        `/api/reviews/${encodeURIComponent(reviewId)}/spending/preview`,
        SpendingSummarySchema,
        { targetCurrency: nextTarget },
      )
      setSummary(data)
      setTarget(nextTarget)
    } catch (e) {
      setError(reviewError(e))
    } finally {
      setLoading(false)
    }
  }, [reviewId])

  useEffect(() => {
    void load(null)
  }, [load])

  return { summary, loading, error, target, load }
}
