/**
 * Retired: the old cross-currency agent analysis summary was removed in Stage A
 * (HA-M6 / T16). Use the per-currency dashboard KPIs, charts and Omni read
 * tools instead.
 */
export async function GET() {
  return Response.json(
    { error: 'Deprecated: use per-currency dashboard summaries' },
    { status: 410 },
  )
}
