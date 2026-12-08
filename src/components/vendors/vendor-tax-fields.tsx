'use client'

import React from 'react'

const CLASSIFICATIONS: Array<[string, string]> = [
  ['UNKNOWN', 'Unknown'],
  ['INDIVIDUAL_SOLE_PROP', 'Individual / sole proprietor'],
  ['LLC_SINGLE_MEMBER', 'LLC (single-member)'],
  ['LLC_PARTNERSHIP', 'LLC (partnership)'],
  ['LLC_S_CORP', 'LLC (S corp)'],
  ['LLC_C_CORP', 'LLC (C corp)'],
  ['PARTNERSHIP', 'Partnership'],
  ['S_CORP', 'S corporation'],
  ['C_CORP', 'C corporation'],
  ['TAX_EXEMPT', 'Tax-exempt'],
  ['GOVERNMENT', 'Government'],
]

const inputClass = 'mt-0.5 w-full rounded border px-2 py-1.5 text-sm bg-background'

/**
 * 1099 tax-profile controls for the vendor edit form (Checkpoint E).
 * The TIN input is write-only: blank keeps the sealed value on file, and
 * only its last 4 digits are ever shown.
 */
export function VendorTaxFields({
  taxClassification,
  onTaxClassificationChange,
  tin,
  onTinChange,
  tinLast4,
  isAttorney,
  onAttorneyChange,
  is1099Trackable,
  onTrackableChange,
}: {
  taxClassification: string
  onTaxClassificationChange: (value: string) => void
  tin: string
  onTinChange: (value: string) => void
  tinLast4: string | null
  isAttorney: boolean
  onAttorneyChange: (value: boolean) => void
  is1099Trackable: boolean
  onTrackableChange: (value: boolean) => void
}) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs text-muted-foreground">Tax classification</label>
          <select value={taxClassification} onChange={(e) => onTaxClassificationChange(e.target.value)} className={inputClass}>
            {CLASSIFICATIONS.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs text-muted-foreground">
            TIN / EIN{tinLast4 ? ` (on file: ••••${tinLast4})` : ''}
          </label>
          <input
            type="password"
            autoComplete="off"
            value={tin}
            onChange={(e) => onTinChange(e.target.value)}
            placeholder={tinLast4 ? 'Leave blank to keep' : 'Enter TIN / EIN'}
            className={inputClass}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={isAttorney} onChange={(e) => onAttorneyChange(e.target.checked)} />
          Attorney (always listed)
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={is1099Trackable} onChange={(e) => onTrackableChange(e.target.checked)} />
          1099-trackable
        </label>
      </div>
    </div>
  )
}
