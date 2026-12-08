/**
 * 1099 readiness CSV export (SDD §3.13.8) — pure string rendering.
 *
 * The CSV is an attended, app-only download for the owner/preparer; it is
 * never sent or filed by the app. The "potentially reportable" disclaimer
 * lives on the in-app report (and the MCP preview), not in the CSV data.
 */
import { centsToString } from '@/lib/tax-close/types'
import type { Tax1099Report } from './compute'

const HEADER = [
  'Vendor',
  'Payee ID',
  'Status',
  'Total (USD)',
  'Excluded network (USD)',
  'TIN status',
  'Candidate lines',
  'Excluded network lines',
]

function escapeCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

export function tax1099ReportToCsv(report: Tax1099Report): string {
  const lines = [HEADER.join(',')]
  for (const row of report.rows) {
    lines.push([
      escapeCell(row.label ?? ''),
      escapeCell(row.payeeId ?? ''),
      row.status,
      centsToString(row.totalCents),
      centsToString(row.excludedNetworkCents),
      row.tinStatus ?? '',
      String(row.candidateLineCount),
      String(row.excludedNetworkLineCount),
    ].join(','))
  }
  return `${lines.join('\n')}\n`
}
