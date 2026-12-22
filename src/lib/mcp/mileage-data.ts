import { z } from 'zod/v4'
import { mileage } from '@/lib/mileage/server'
import { id } from './finance-data'
import { toLegacyProjectFields } from '@/lib/project-fields-v4'

/**
 * Mileage-log MCP tools (R2). Registered only behind
 * `PROPERTY_ACCOUNTING_ENABLED=1`. `create_mileage_trip` is owner-stated:
 * provenance is forced to OWNER_STATED and the service forces
 * `recordedAs: RECONSTRUCTED`, so agent-logged trips never masquerade as
 * contemporaneous records.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')

export const listMileageTripsSchema = z.strictObject({
  projectId: id.nullable().optional().describe('Property (project) ID. Omit for all trips.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  year: z.number().int().min(1900).max(2100).optional(),
  vehicleLabel: z.string().trim().min(1).max(100).optional(),
}).transform(toLegacyProjectFields)

export const summarizeMileageSchema = z.strictObject({
  projectId: id.nullable().optional().describe('Property (project) ID. Omit for all trips.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  year: z.number().int().min(1900).max(2100).optional(),
}).transform(toLegacyProjectFields)

export const createMileageTripSchema = z.strictObject({
  projectId: id.nullable().optional().describe('Property (project) ID the trip belongs to, or null/omit when unassigned.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  date: day.describe('YYYY-MM-DD trip date. Dates without a published IRS rate are rejected.'),
  origin: z.string().trim().min(1).max(500),
  destination: z.string().trim().min(1).max(500),
  purpose: z.string().trim().min(1).max(500),
  miles: z.string().trim().regex(/^\d+(\.\d{1,2})?$/, 'Miles must be a decimal with at most 2dp')
    .describe('One-way miles as a decimal string, e.g. "12.34".'),
  roundTrip: z.boolean().optional(),
  vehicleLabel: z.string().trim().min(1).max(100),
  notes: z.string().max(500).nullable().optional(),
}).transform(toLegacyProjectFields)

export async function listMileageTripsTool(userId: string, input: z.output<typeof listMileageTripsSchema>) {
  return { items: await mileage.listMileageTrips(userId, input), nextPage: null }
}

export async function summarizeMileageTool(userId: string, input: z.output<typeof summarizeMileageSchema>) {
  return mileage.getMileageSummary(userId, input)
}

export async function createMileageTripTool(userId: string, input: z.output<typeof createMileageTripSchema>) {
  return mileage.createMileageTrip(userId, { ...input, provenance: 'OWNER_STATED' })
}
