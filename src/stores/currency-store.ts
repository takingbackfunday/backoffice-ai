import { create } from 'zustand'
import type { DashboardCurrency } from '@/lib/currency'
import { DEFAULT_CURRENCY, isDashboardCurrency } from '@/lib/currency'

interface CurrencyStore {
  currency: DashboardCurrency
  hydrated: boolean
  hydrate: (initial?: DashboardCurrency) => Promise<void>
  setCurrency: (c: DashboardCurrency) => void
}

let generation = 0
let hydratePromise: Promise<void> | null = null
let postInFlight = false
let queuedCurrency: DashboardCurrency | null = null

async function drainCurrencyPosts() {
  if (postInFlight || queuedCurrency === null) return

  const next = queuedCurrency
  queuedCurrency = null
  postInFlight = true
  try {
    await fetch('/api/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dashboardCurrency: next }),
    })
  } catch { /* non-critical */ } finally {
    postInFlight = false
    if (queuedCurrency !== null) void drainCurrencyPosts()
  }
}

export const useCurrencyStore = create<CurrencyStore>((set, get) => ({
  currency: DEFAULT_CURRENCY,
  hydrated: false,

  hydrate: (initial?: DashboardCurrency) => {
    if (initial) {
      generation += 1
      hydratePromise = null
      if (postInFlight || queuedCurrency !== null) {
        set({ hydrated: true })
      } else {
        set({ currency: initial, hydrated: true })
      }
      return Promise.resolve()
    }

    if (get().hydrated) return Promise.resolve()
    if (hydratePromise) return hydratePromise

    const requestGeneration = generation
    let request: Promise<void> | null = null
    request = (async () => {
      try {
        const r = await fetch('/api/preferences')
        const res = await r.json()
        if (requestGeneration !== generation) return
        const raw = res?.data?.dashboardCurrency
        const next = isDashboardCurrency(raw) ? raw : DEFAULT_CURRENCY
        set({ currency: next, hydrated: true })
      } catch {
        if (requestGeneration === generation) set({ hydrated: true })
      } finally {
        if (hydratePromise === request) hydratePromise = null
      }
    })()
    hydratePromise = request
    return request
  },

  setCurrency: (c: DashboardCurrency) => {
    generation += 1
    queuedCurrency = c
    set({ currency: c, hydrated: true })
    void drainCurrencyPosts()
  },
}))
