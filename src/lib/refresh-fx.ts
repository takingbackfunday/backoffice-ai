import { prisma } from '@/lib/prisma'
import { clearFxRateCache } from '@/lib/fx'
import { monthlyRates } from '@/lib/fx-feed'

export async function refreshFx() {
  const today = new Date().toISOString().slice(0, 10)
  const start = new Date(`${today.slice(0, 7)}-01`)
  start.setUTCFullYear(start.getUTCFullYear() - 1)
  const quotes = ['USD', 'GBP'] as const
  const existing = await prisma.fxRate.findMany({
    where: { base: 'EUR', month: { gte: start.toISOString().slice(0, 7) }, isOfficial: true },
    select: { month: true, quote: true },
  })
  const final = new Set(existing.map(row => `${row.month}:${row.quote}`))
  // Include at least the previous month for weekends at month rollover.
  const previous = new Date(`${today.slice(0, 7)}-01`)
  previous.setUTCMonth(previous.getUTCMonth() - 1)
  while (start < previous && quotes.every(q => final.has(`${start.toISOString().slice(0, 7)}:${q}`))) {
    start.setUTCMonth(start.getUTCMonth() + 1)
  }
  const rows = await monthlyRates(start.toISOString().slice(0, 7), today)
  const writes = rows.flatMap(row => quotes.flatMap(quote => {
    if (final.has(`${row.month}:${quote}`)) return []
    const key = { month: row.month, base: 'EUR', quote }
    const data = { rate: row[quote], isOfficial: row.isOfficial }
    return [prisma.fxRate.upsert({
      where: { month_base_quote: key }, create: { ...key, ...data }, update: data,
    })]
  }))
  if (writes.length) {
    await prisma.$transaction(writes)
    clearFxRateCache()
  }
  return { ...rows.at(-1), ratesWritten: writes.length }
}
