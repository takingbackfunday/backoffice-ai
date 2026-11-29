/**
 * Rental tax-year close — pure logic core.
 *
 * Pure, database-free implementations of the four SDD processing rules:
 *   reconcilePeriod  → Rule 1 (reconcile by statement period)
 *   validateAllocationSet / allocationEffects → Rule 2 (allocate in integer cents)
 *   buildBridge      → Rule 3 (disjoint bridge)
 *   freezeSnapshot   → Rule 4 (freeze the handoff)
 *
 * The Prisma-wired tax-close service builds on these; MCP tools and the
 * accountant export call the service so all three share the same rules.
 */

export * from './types'
export * from './reconcile'
export * from './allocate'
export * from './bridge'
export * from './snapshot'
