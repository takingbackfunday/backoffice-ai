import { z } from 'zod/v4'

export const varianceColumn = z.enum(['CURRENT', 'PRIOR_YTD', 'PRIOR_FY', 'VARIANCE'])
const noteKey = z.string().min(1).max(500)
const entry = z.strictObject({ lineKey: noteKey, column: varianceColumn, text: z.string().trim().min(1).max(500) })
export const varianceNotesInput = z.strictObject({ expectedUpdatedAt: z.iso.datetime({ precision: 3 }), notes: z.array(entry).max(100)
  .refine(notes => new Set(notes.map(note => JSON.stringify([note.lineKey, note.column]))).size === notes.length, 'One note per line and column.') })
const storedNotes = z.array(entry.extend({ byUserId: z.string(), at: z.iso.datetime() })).max(100)
export type VarianceNote = z.output<typeof storedNotes>[number]

export function readVarianceNotes(value: unknown): VarianceNote[] {
  const parsed = storedNotes.safeParse(value)
  return parsed.success ? parsed.data : []
}
