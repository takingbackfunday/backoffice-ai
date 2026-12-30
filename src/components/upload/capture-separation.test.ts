import { describe, expect, it } from 'vitest'
import type { FilePreviewMeta, UploadFile } from '@/types'
import { findCaptureSeparationIssue } from './capture-separation'

const csvFile = (filename = 'statement.csv'): UploadFile => ({
  filename, headers: ['Date'], csvText: 'Date,Amount\n2026-01-01,-10', source: 'csv',
})
const excelFile = (filename = 'sheet.xlsx'): UploadFile => ({
  filename, headers: ['Date'], csvText: 'Date,Amount\n2026-01-01,-10', source: 'excel',
})
const pdfFile = (filename = 'statement.pdf'): UploadFile => ({
  filename, headers: ['Date'], csvText: 'Date,Amount\n2026-01-01,-10', source: 'pdf',
})
const bankFile = (filename = 'bank.csv'): UploadFile => ({
  ...csvFile(filename),
  original: { kind: 'bank', sessionId: 's1', artifactId: 'a1', filename, mimeType: 'text/csv' },
})
const meta = (filename: string, token?: string): FilePreviewMeta => ({
  filename, rowCount: 1, unreadable: 0, ...(token ? { sourceManifest: token } : {}),
})

describe('findCaptureSeparationIssue', () => {
  it('allows an all-CSV capture submission with matching signed tokens', () => {
    const issue = findCaptureSeparationIssue({
      files: [csvFile('a.csv'), csvFile('b.csv')],
      perFile: [meta('a.csv', 't0'), meta('b.csv', 't1')],
      source: 'csv',
    })
    expect(issue).toBeNull()
  })

  it('never broadly blocks uncaptured mixed formats (no tokens echoed)', () => {
    expect(findCaptureSeparationIssue({
      files: [csvFile('a.csv'), excelFile('b.xlsx'), pdfFile('c.pdf')],
      perFile: [meta('a.csv'), meta('b.xlsx'), meta('c.pdf')],
      source: 'csv',
    })).toBeNull()

    // Bank-worker files never echo tokens even when stale perFile carries one.
    expect(findCaptureSeparationIssue({
      files: [bankFile()],
      perFile: [meta('bank.csv', 'stale-token')],
      source: 'csv',
    })).toBeNull()
  })

  it('detects signed CSVs mixed with an Excel input and explains which to separate', () => {
    const issue = findCaptureSeparationIssue({
      files: [csvFile('bank-jan.csv'), excelFile('sheet-feb.xlsx')],
      perFile: [meta('bank-jan.csv', 't0'), meta('sheet-feb.xlsx')],
      source: 'csv',
    })
    expect(issue?.kind).toBe('mixed_inputs')
    expect(issue?.readyCsvNames).toEqual(['bank-jan.csv'])
    expect(issue?.separateNames).toEqual(['sheet-feb.xlsx'])
    expect(issue?.message).toContain('"bank-jan.csv"')
    expect(issue?.message).toContain('"sheet-feb.xlsx"')
    expect(issue?.message).toContain('an Excel file')
    expect(issue?.message).toContain('Nothing was imported.')
    expect(issue?.message).toContain('import it separately')
    expect(issue?.message).toContain('without the automatic bank check')
  })

  it('flags PDF and non-csv-first ordering (profile.source not csv)', () => {
    const issue = findCaptureSeparationIssue({
      files: [pdfFile('statement.pdf'), csvFile('bank.csv')],
      perFile: [meta('statement.pdf'), meta('bank.csv', 't1')],
      source: 'pdf',
    })
    expect(issue?.kind).toBe('mixed_inputs')
    expect(issue?.readyCsvNames).toEqual(['bank.csv'])
    expect(issue?.separateNames).toEqual(['statement.pdf'])
    expect(issue?.message).toContain('a PDF file')
  })

  it('flags a signed CSV mixed with a converted bank download whose token is not echoed', () => {
    const issue = findCaptureSeparationIssue({
      files: [csvFile('owner.csv'), bankFile('bank-download.csv')],
      perFile: [meta('owner.csv', 't0'), meta('bank-download.csv', 't1')],
      source: 'csv',
    })
    expect(issue?.kind).toBe('mixed_inputs')
    expect(issue?.separateNames).toEqual(['bank-download.csv'])
    expect(issue?.message).toContain('converted bank download')
  })

  it('uses stale-preview guidance rather than blaming formats when CSV tokens are partial or misaligned', () => {
    const partial = findCaptureSeparationIssue({
      files: [csvFile('a.csv'), csvFile('b.csv')],
      perFile: [meta('a.csv', 't0')],
      source: 'csv',
    })
    expect(partial?.kind).toBe('stale_preview')
    expect(partial?.message).toContain('"b.csv"')
    expect(partial?.message).toContain('Refresh the preview')
    expect(partial?.message).not.toContain('Excel')
  })
})
