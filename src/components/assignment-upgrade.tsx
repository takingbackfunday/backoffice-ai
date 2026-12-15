'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { isBusiness, missingBuiltIns, type AssignmentProject } from '@/lib/assignments'
import type { BusinessType } from '@/lib/business-type'

export type AssignmentContext = { businessType: BusinessType | null; projects: AssignmentProject[] }

/** Upgrade only after hydration. The server render and link prefetch stay read-only. */
export function AssignmentUpgrade({ businessType, projects }: AssignmentContext) {
  return isBusiness(businessType) && missingBuiltIns(businessType, projects).length
    ? <Provision key={businessType} businessType={businessType} /> : null
}

function Provision({ businessType }: { businessType: BusinessType }) {
  const router = useRouter()
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/setup/business-type', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ businessType, upgradeOnly: true }),
      signal: controller.signal,
    }).then(async response => {
      if (!response.ok || (await response.json()).data?.businessType !== businessType) throw new Error()
      if (!controller.signal.aborted) router.refresh()
    }).catch(() => { if (!controller.signal.aborted) setFailure(true) })
    return () => controller.abort()
  }, [businessType, router, attempt])
  return failure
    ? <div role="alert" className="mb-3 text-sm">Couldn’t load business assignments.{' '}
        <button type="button" className="min-h-11 underline" onClick={() => {
          setFailure(false)
          setAttempt(n => n + 1)
        }}>Retry setup</button>
      </div>
    : <p role="status" className="mb-3 text-sm">Preparing business assignments…</p>
}
