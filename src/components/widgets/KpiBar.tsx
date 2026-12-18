'use client'

import { useEffect, useState } from 'react'
import type { KpiData } from '@/app/api/widgets/kpi/route'
import type { DashboardCurrency } from '@/lib/currency'
import { CURRENCY_SYMBOLS, DEFAULT_CURRENCY } from '@/lib/currency'
import { UndecidedBusinessNotice } from '@/components/undecided-business-notice'

function fmt(value: number | null | undefined, currency: string): string {
  if (value == null || !isFinite(value)) return ''
  const sym = CURRENCY_SYMBOLS[currency as DashboardCurrency] ?? CURRENCY_SYMBOLS[DEFAULT_CURRENCY]
  const abs = Math.abs(value)
  if (abs >= 1_000_000) return `${sym}${(value / 1_000_000).toFixed(1)}M`
  if (abs >= 1000) return `${sym}${(value / 1000).toFixed(1)}k`
  return `${sym}${value.toFixed(0)}`
}

function Delta({ value, invert = false }: { value: number | null; invert?: boolean }) {
  if (value === null) return null
  // invert: for expenses, a positive delta (spent more) is bad
  const isGood = invert ? value <= 0 : value >= 0
  const sign = value > 0 ? '+' : ''
  return (
    <span className={`text-[10px] font-medium ${isGood ? 'text-emerald-600' : 'text-red-500'}`}>
      {sign}{value}%
    </span>
  )
}

function KpiCard({
  label,
  value,
  delta,
  invertDelta,
  sub,
}: {
  label: string
  value: string
  delta: number | null
  invertDelta?: boolean
  sub?: string
}) {
  return (
    <div className="flex flex-col gap-0.5 px-6 py-4 border-b sm:border-b-0 border-black/[0.06] sm:border-r last:border-b-0 sm:last:border-r-0 flex-1">
      <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">{label}</p>
      <div className="flex items-baseline gap-1.5">
        <span className="text-lg font-semibold tabular-nums tracking-tight">{value}</span>
        <Delta value={delta} invert={invertDelta} />
      </div>
      {sub && <p className="text-[10px] text-muted-foreground">{sub}</p>}
    </div>
  )
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split('-')
  return new Date(Number(y), Number(m) - 1).toLocaleString('default', { month: 'long', year: 'numeric' })
}

interface KpiBarProps {
  currency: DashboardCurrency
}

export function KpiBar({ currency }: KpiBarProps) {
  const [data, setData] = useState<KpiData | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    setData(null)
    fetch(`/api/widgets/kpi?currency=${currency}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((json) => {
        if (!controller.signal.aborted && !json.error) setData(json.data)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return
        setData(null)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [currency])

  if (loading) {
    return (
      <div className="rounded-lg border bg-white flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
        <span className="inline-block w-3 h-3 rounded-full border-2 border-[#534AB7] border-t-transparent animate-spin" />
        Loading KPIs…
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="space-y-3">
      <div className="rounded-lg border bg-white">
        <div className="flex flex-col sm:flex-row sm:items-center sm:divide-x divide-black/[0.06]">
          <div className="px-4 py-3 shrink-0 border-b sm:border-b-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">Last month</p>
            <p className="text-xs font-medium text-foreground mt-0.5">{monthLabel(data.month)}</p>
          </div>
          <KpiCard
            label="Revenue"
            value={fmt(data.revenue, currency)}
            delta={data.revenueDelta}
          />
          <KpiCard
            label="Expenses"
            value={fmt(data.expenses, currency)}
            delta={data.expensesDelta}
            invertDelta
          />
          <KpiCard
            label="Saving rate"
            value={`${data.savingRate}%`}
            delta={data.savingRateDelta}
            sub="% of revenue kept"
          />
          <KpiCard
            label="Net worth"
            value={fmt(data.netWorth, currency)}
            delta={data.netWorthDelta}
          />
        </div>
        {data.missingCurrencies?.length > 0 && (
          <p className="px-4 py-2 text-[10px] text-amber-700 border-t border-black/[0.06]">
            Excluded from {currency} totals (no FX rate): {data.missingCurrencies.join(', ')}
          </p>
        )}
      </div>
      {data.undecidedView && <UndecidedBusinessNotice snapshot={data.undecidedView} />}
    </div>
  )
}
