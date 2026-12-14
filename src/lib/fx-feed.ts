import { z } from 'zod'

const observation = z.object({
  USD: z.number().positive().finite(),
  GBP: z.number().positive().finite(),
})
const feed = z.object({
  base: z.literal('EUR'),
  rates: z.record(z.string(), observation),
})

export async function monthlyRates(startMonth: string, today: string) {
  const url = `https://api.frankfurter.dev/v1/${startMonth}-01..${today}?base=EUR&symbols=USD,GBP`
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error(`FX feed HTTP ${response.status}`)
  const { rates } = feed.parse(await response.json())
  const dates = Object.keys(rates).sort()
  const latest = dates.at(-1)
  if (!latest || Date.parse(today) - Date.parse(latest) > 5 * 86400000) {
    throw new Error('Empty or stale FX feed')
  }
  const byMonth = new Map<string, string>()
  for (const date of dates) {
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || date > today ||
        new Date(date).toISOString().slice(0, 10) !== date) throw new Error('Invalid FX date')
    if (date >= startMonth) byMonth.set(date.slice(0, 7), date)
  }
  // Only finalize a month once we have observed a subsequent trading month.
  const result = []
  for (const d = new Date(`${startMonth}-01`); d <= new Date(latest); d.setUTCMonth(d.getUTCMonth() + 1)) {
    const month = d.toISOString().slice(0, 7)
    const date = byMonth.get(month)
    if (!date || Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) - Date.parse(date) > 5 * 86400000 &&
        month < latest.slice(0, 7)) throw new Error(`Incomplete FX feed for ${month}`)
    result.push({ month, date, ...rates[date], isOfficial: month < latest.slice(0, 7) })
  }
  return result
}
