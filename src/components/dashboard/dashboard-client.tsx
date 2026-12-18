'use client'

import { useEffect, useState } from 'react'
import { DashboardHeader } from './dashboard-header'
import { KpiBar } from '@/components/widgets/KpiBar'
import { DashboardChartsWidget } from '@/components/widgets/DashboardChartsWidget'
import { AgentQA } from '@/components/dashboard/agent-qa'
import { useCurrencyStore } from '@/stores/currency-store'
import type { DashboardCurrency } from '@/lib/currency'

interface DashboardClientProps {
  initialCurrency: DashboardCurrency
}

export function DashboardClient({ initialCurrency }: DashboardClientProps) {
  const { currency, hydrated, hydrate } = useCurrencyStore()
  const [reconciled, setReconciled] = useState(false)
  const effectiveCurrency = reconciled && hydrated ? currency : initialCurrency

  useEffect(() => {
    void hydrate(initialCurrency)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReconciled(true)
  }, [hydrate, initialCurrency])

  return (
    <>
      <DashboardHeader />
      <main className="flex-1 p-4 sm:p-5 space-y-4 max-w-[1200px] w-full" role="main">
        {/* KPI strip — last full month */}
        <KpiBar currency={effectiveCurrency} />

        {/* Charts widget with shared filter bar */}
        <DashboardChartsWidget currency={effectiveCurrency} />

        <AgentQA />
      </main>
    </>
  )
}
