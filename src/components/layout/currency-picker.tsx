'use client'

import { useEffect } from 'react'
import { useCurrencyStore } from '@/stores/currency-store'
import { CURRENCIES } from '@/lib/currency'

export function CurrencyPicker() {
  const { currency, hydrated, hydrate, setCurrency } = useCurrencyStore()

  useEffect(() => {
    hydrate()
  }, [hydrate])

  return (
    <div
      className={`flex items-center gap-0.5 rounded-lg border border-black/10 p-0.5 bg-white transition-opacity ${
        hydrated ? 'opacity-100' : 'opacity-40'
      }`}
      aria-label="Display currency"
    >
      {CURRENCIES.map((c) => (
        <button
          key={c.value}
          onClick={() => setCurrency(c.value)}
          title={c.label}
          aria-pressed={c.value === currency}
          disabled={!hydrated}
          className={`flex items-center gap-1 px-2 py-1 max-md:min-h-11 md:px-2.5 rounded-md text-[11px] font-medium transition-colors ${
            c.value === currency
              ? 'bg-[#3C3489] text-white'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <span aria-hidden="true">{c.symbol}</span>
          <span className="sr-only md:not-sr-only">{c.label}</span>
        </button>
      ))}
    </div>
  )
}
