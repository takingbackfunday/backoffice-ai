const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function daysInMonth(year: number, month: number) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 31
}

export function generatedPeriodLabel(start: string, end: string) {
  if (!start || !end) return ''
  const [sy, sm, sd] = start.split('-').map(Number)
  const [ey, em, ed] = end.split('-').map(Number)
  if ([sy, sm, sd, ey, em, ed].some(n => !Number.isFinite(n))) return start === end ? start : `${start} – ${end}`
  if (sy === ey && sm === em && sd === 1 && ed === daysInMonth(sy, sm) && MONTHS[sm - 1]) {
    return `${MONTHS[sm - 1]} ${sy}`
  }
  return start === end ? start : `${start} – ${end}`
}

export function isGeneratedPeriodLabel(label: string, start: string, end: string) {
  if (label === generatedPeriodLabel(start, end)) return true
  const [sy, sm, sd] = start.split('-').map(Number)
  const [ey, em, ed] = end.split('-').map(Number)
  return sy === ey && sm === em && sd === 1 && ed === daysInMonth(sy, sm) && label === start.slice(0, 7)
}
