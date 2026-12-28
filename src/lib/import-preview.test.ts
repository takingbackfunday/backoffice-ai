import { describe, expect, it } from 'vitest'
import { canCheckExistingEntries, previewAssignmentChoice, selectedForImport, undecidedImportCount } from './import-preview'
import type { FilePreviewMeta, PreviewRow, UploadFile } from '@/types'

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

  describe('canCheckExistingEntries (replay-only)', () => {
    const file = (overrides: Partial<UploadFile> = {}): UploadFile => ({
      filename: 'statement.csv', headers: ['Date'], csvText: 'Date\n', source: 'csv', ...overrides,
    })
    const meta = (overrides: Partial<FilePreviewMeta> = {}): FilePreviewMeta => ({
      filename: 'statement.csv', rowCount: 1, unreadable: 0, canCheckExisting: true, ...overrides,
    })
    const dup = (overrides: Partial<PreviewRow> = {}): PreviewRow => ({
      ...base, isDuplicate: true, existingCount: 1, occurrence: 0, ...overrides,
    })
    const eligible = {
      rows: [dup()],
      files: [file()],
      perFile: [meta({ sourceManifest: 'token-file-0' })],
      unreadableCount: 0,
    }

    it('allows all-duplicate rows when every file carries its own distinct token', () => {
      expect(canCheckExistingEntries(eligible)).toBe(true)
      expect(canCheckExistingEntries({
        rows: [dup({ filename: 'a.csv' }), dup({ fileIndex: 1, filename: 'b.csv' })],
        files: [file({ filename: 'a.csv' }), file({ filename: 'b.csv' })],
        perFile: [meta({ filename: 'a.csv', sourceManifest: 'token-file-0' }), meta({ filename: 'b.csv', sourceManifest: 'token-file-1' })],
        unreadableCount: 0,
      })).toBe(true)
    })

    it('rejects when any file lacks a manifest (mixed eligible / flag-off legacy)', () => {
      expect(canCheckExistingEntries({ ...eligible, perFile: [meta()] })).toBe(false)
      expect(canCheckExistingEntries({ ...eligible, perFile: [meta({ sourceManifest: 'token', canCheckExisting: false })] })).toBe(false)
      expect(canCheckExistingEntries({
        rows: [dup(), dup({ fileIndex: 1 })],
        files: [file(), file()],
        perFile: [meta({ sourceManifest: 'token-file-0' }), meta()],
        unreadableCount: 0,
      })).toBe(false)
    })

    it('rejects non-duplicate, locked, selected, unreadable, empty and mismatched previews', () => {
      expect(canCheckExistingEntries({ ...eligible, rows: [dup({ isDuplicate: false })] })).toBe(false)
      expect(canCheckExistingEntries({ ...eligible, rows: [dup({ locked: true })] })).toBe(false)
      expect(canCheckExistingEntries({ ...eligible, rows: [dup({ isDuplicate: false, overlapWarning: true, includeOverlap: true })] })).toBe(false)
      expect(canCheckExistingEntries({ ...eligible, unreadableCount: 1 })).toBe(false)
      expect(canCheckExistingEntries({ ...eligible, perFile: [meta({ sourceManifest: 'token-file-0', unreadable: 2 })] })).toBe(false)
      expect(canCheckExistingEntries({ ...eligible, rows: [] })).toBe(false)
      expect(canCheckExistingEntries({ ...eligible, perFile: [] })).toBe(false)
    })

    it('excludes bank-worker files even when a manifest is present', () => {
      const bankFile = file({
        original: { kind: 'bank', sessionId: 's1', artifactId: 'a1', filename: 'bank.csv', mimeType: 'text/csv' },
      })
      expect(canCheckExistingEntries({ ...eligible, files: [bankFile] })).toBe(false)
    })
  })
})
