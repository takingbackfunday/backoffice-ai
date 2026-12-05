import { hashCanonical } from '@/lib/tax-close/snapshot'

export type InputFingerprints = Record<string, string>

export function fingerprintInputs(inputs: Record<string, unknown>): InputFingerprints {
  return Object.fromEntries(Object.entries(inputs).map(([name, data]) => [name, hashCanonical(data)]))
}

export function readFingerprints(value: unknown): InputFingerprints | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value)
  if (!entries.length || entries.some(([, digest]) => typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) return null
  return Object.fromEntries(entries)
}

export function changedInputs(frozen: InputFingerprints, live: InputFingerprints) {
  return [...new Set([...Object.keys(frozen), ...Object.keys(live)])].filter(name => frozen[name] !== live[name]).sort()
}
