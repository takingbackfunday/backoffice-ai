const THIRTY_DAYS_MS = 30 * 24 * 60 * 60_000

export function purgeDeadline(state: 'PENDING' | 'DISCARDED' | 'APPLIED', expiryOrResolution: Date) {
  if (state !== 'APPLIED') return new Date(expiryOrResolution.getTime() + THIRTY_DAYS_MS)

  // Twelve calendar months in UTC. Clamp Feb 29 to the final day of February.
  const deadline = new Date(expiryOrResolution)
  const month = deadline.getUTCMonth()
  deadline.setUTCFullYear(deadline.getUTCFullYear() + 1)
  if (deadline.getUTCMonth() !== month) deadline.setUTCDate(0)
  return deadline
}
