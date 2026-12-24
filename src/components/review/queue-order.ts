/**
 * UI re-export of the shared pure queue policy. The canonical implementation
 * lives in `src/lib/domain/review-queue.ts` (no Node/database/React imports)
 * so the web workspace and the MCP review reads order and label decisions
 * identically. Keep this module as a re-export only.
 */
export * from '@/lib/domain/review-queue'
