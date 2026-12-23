import { describe, expect, it } from 'vitest'
import { generatedPeriodLabel, isGeneratedPeriodLabel } from './period-label'

describe('generatedPeriodLabel', () => {
  it('names a full calendar month', () => {
    expect(generatedPeriodLabel('2026-11-01', '2026-11-30')).toBe('November 2026')
    expect(generatedPeriodLabel('2026-02-01', '2026-02-28')).toBe('February 2026')
    expect(generatedPeriodLabel('2028-02-01', '2028-02-29')).toBe('February 2028')
    expect(generatedPeriodLabel('2026-12-01', '2026-12-31')).toBe('December 2026')
  })

  it('shows the range for non-month ranges', () => {
    expect(generatedPeriodLabel('2026-11-01', '2026-11-20')).toBe('2026-11-01 – 2026-11-20')
    expect(generatedPeriodLabel('2026-11-02', '2026-11-30')).toBe('2026-11-02 – 2026-11-30')
    expect(generatedPeriodLabel('2026-11-01', '2026-12-31')).toBe('2026-11-01 – 2026-12-31')
  })

  it('shows a single day for a one-day period', () => {
    expect(generatedPeriodLabel('2026-11-15', '2026-11-15')).toBe('2026-11-15')
  })
})

describe('isGeneratedPeriodLabel', () => {
  it('accepts the generated label and the legacy YYYY-MM label for a full month', () => {
    expect(isGeneratedPeriodLabel('November 2026', '2026-11-01', '2026-11-30')).toBe(true)
    expect(isGeneratedPeriodLabel('2026-11', '2026-11-01', '2026-11-30')).toBe(true)
  })

  it('rejects custom labels and YYYY-MM labels for partial months', () => {
    expect(isGeneratedPeriodLabel('My November', '2026-11-01', '2026-11-30')).toBe(false)
    expect(isGeneratedPeriodLabel('2026-11', '2026-11-01', '2026-11-20')).toBe(false)
    expect(isGeneratedPeriodLabel('2026-12', '2026-11-01', '2026-11-30')).toBe(false)
  })
})
