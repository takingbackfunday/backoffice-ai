/**
 * Rule 4 — Freeze the handoff.
 *
 * Preview and export read the same snapshot. An edit creates a new live
 * version; a revised export requires a new snapshot. Prior snapshots stay
 * reproducible because a snapshot is content-addressed: its hash is derived
 * deterministically from scope, source/allocation versions, the tax-line
 * mapping version, totals, evidence references, and unresolved items.
 *
 * Server-only: uses `node:crypto`.
 */

import { createHash } from 'node:crypto'

export type SnapshotPayload = {
  scope: unknown
  sourceVersions: unknown
  allocationVersions: unknown
  taxMapVersion: string
  totals: unknown
  unresolvedItems: unknown
  evidenceRefs: unknown
}

export type SnapshotMeta = {
  revision: number
  createdByUserId?: string | null
  isDraft?: boolean
  /** ISO timestamp; defaults to now. Pass explicitly for reproducible tests. */
  createdAt?: string
}

export type FrozenSnapshot = SnapshotPayload & {
  revision: number
  contentHash: string
  createdAt: string
  isDraft: boolean
  createdByUserId: string | null
}

/** Deterministic JSON: object keys sorted, arrays kept in order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = Object.create(null)
    for (const key of Object.keys(record).sort()) out[key] = sortValue(record[key])
    return out
  }
  return value
}

/** SHA-256 of any canonical JSON value; the one hashing primitive for snapshots. */
export function hashCanonical(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

/** SHA-256 of the canonical payload. Same content ⇒ same hash, always. */
export function computeSnapshotHash(payload: SnapshotPayload): string {
  return hashCanonical(payload)
}

export function freezeSnapshot(payload: SnapshotPayload, meta: SnapshotMeta): FrozenSnapshot {
  if (!Number.isSafeInteger(meta.revision) || meta.revision < 1) {
    throw new Error('snapshot revision must be a positive integer')
  }
  return {
    scope: payload.scope,
    sourceVersions: payload.sourceVersions,
    allocationVersions: payload.allocationVersions,
    taxMapVersion: payload.taxMapVersion,
    totals: payload.totals,
    unresolvedItems: payload.unresolvedItems,
    evidenceRefs: payload.evidenceRefs,
    revision: meta.revision,
    contentHash: computeSnapshotHash(payload),
    createdAt: meta.createdAt ?? new Date().toISOString(),
    isDraft: meta.isDraft ?? true,
    createdByUserId: meta.createdByUserId ?? null,
  }
}

/** Two frozen snapshots agree only when their content hash matches. */
export function snapshotsAgree(a: { contentHash: string }, b: { contentHash: string }): boolean {
  return a.contentHash === b.contentHash
}
