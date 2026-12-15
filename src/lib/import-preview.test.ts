import { describe, expect, it } from 'vitest'
import { previewAssignmentChoice, selectedForImport, undecidedImportCount } from './import-preview'
import type { PreviewRow } from '@/types'

const base = { date: '2026-12-01', description: 'Cleaning', amount: -60, duplicateHash: 'h', rawData: {} } as PreviewRow

describe('upload assignment preview', () => {
  it('keeps explicit choices (including null), rule suggestions and file defaults in order', () => {
    expect(previewAssignmentChoice({ ...base, projectId: null, suggestedProjectId: 'oak' }, { 0: 'overhead' })).toBeNull()
    expect(previewAssignmentChoice({ ...base, suggestedProjectId: 'oak' }, { 0: 'overhead' })).toBe('oak')
    expect(previewAssignmentChoice({ ...base }, { 0: 'overhead' })).toBe('overhead')
    expect(previewAssignmentChoice({ ...base }, {})).toBeUndefined()
  })

  it('counts only selected new business rows with no destination; personal mode never prompts', () => {
    const rows: PreviewRow[] = [
      { ...base, duplicateHash: 'a' },
      { ...base, duplicateHash: 'b', fileIndex: 1 },
      { ...base, duplicateHash: 'c', projectId: null, suggestedProjectId: 'oak' },
      { ...base, duplicateHash: 'd', suggestedProjectId: 'oak' },
      { ...base, duplicateHash: 'e', isDuplicate: true },
      { ...base, duplicateHash: 'f', locked: true },
      { ...base, duplicateHash: 'g', overlapWarning: true },
    ]
    expect(undecidedImportCount(rows, 'property', { 0: 'overhead', 1: 'overhead' })).toBe(1) // explicit null wins
    expect(undecidedImportCount(rows, 'property', { 0: 'overhead' })).toBe(2) // row b has no file-1 default
    expect(undecidedImportCount(rows, 'property', {})).toBe(3)
    expect(undecidedImportCount(rows, 'personal', {})).toBe(0)
    expect(undecidedImportCount(rows, null, {})).toBe(0)
    expect(selectedForImport(rows[6])).toBe(false)
  })
})
