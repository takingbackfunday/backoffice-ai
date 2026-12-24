import type { z } from 'zod/v4'
import {
  listReviewsSchema, listReviewsTool, getReviewSchema, getReviewTool,
  getReviewReceiptsSchema, getReviewReceiptsTool, getObservedCoverageSchema, getObservedCoverageTool,
  mcpReviewHandoffEnabled,
} from './review-tools'
import {
  listReviewsOutputSchema, getReviewOutputSchema, getReviewReceiptsOutputSchema, getObservedCoverageOutputSchema,
} from './output-schemas'
import {
  scopedListReviewsSchema, scopedListReviewsOutputSchema, getReviewStatusSchema, getReviewStatusOutputSchema,
  listReviewItemsSchema, listReviewItemsOutputSchema, getReviewItemSchema, getReviewItemOutputSchema,
} from './review-read-schemas'
import { scopedListReviewsTool } from './review-discovery'
import { getReviewStatusTool, listReviewItemsTool, getReviewItemTool } from './review-reads'
import { previewReviewDecisionSchema, previewReviewDecisionOutputSchema } from './review-prepare-schemas'
import { previewReviewDecisionTool } from './review-prepare'

type ReviewRead<S extends z.ZodType> = {
  name: string
  title: string
  description: string
  input: S
  output: z.ZodType
  run: (userId: string, input: z.output<S>) => Promise<unknown>
}

export function registerReviewTools(register: <S extends z.ZodType>(spec: ReviewRead<S> & {
  family: 'review'; effect: 'read' | 'simulate'; approvalPaths: readonly []; enabled: boolean
}) => void, closeEnabled: boolean) {
  const handoff = mcpReviewHandoffEnabled()
  const reads = handoff && process.env.MCP_REVIEW_READS_ENABLED === '1'
  const prepare = handoff && reads && process.env.MCP_REVIEW_PREPARE_ENABLED === '1'
  const coverage = 'The "reconciled" coverage tier includes owner attestations.' +
    (closeEnabled ? ' Check get_close_status for the relevant close before claiming bank reconciliation.' : ' Bank reconciliation is not established.')
  function read<S extends z.ZodType>(spec: ReviewRead<S>, enabled = handoff) {
    register({ ...spec, enabled, family: 'review', effect: 'read', approvalPaths: [] })
  }

  const list = { name: 'list_reviews', title: 'List reviews' }
  if (reads) {
    read({
      ...list, input: scopedListReviewsSchema, output: scopedListReviewsOutputSchema, run: scopedListReviewsTool,
      description: 'Find Monthly Reviews overlapping an inclusive periodStart and periodEnd, or omit both for all saved reviews. Compare dates and account sets; ask if ambiguous. Suggestions reflect activity or a comparable selection. Status is stored; use get_review_status for live progress. Creates nothing.',
    })
  } else {
    read({
      ...list, input: listReviewsSchema, output: listReviewsOutputSchema, run: listReviewsTool,
      description: 'List saved Monthly Reviews with dates, account sets, stored status and suggested next scope. Compare overlapping scopes separately. Read get_review for live status; changes stay in Backoffice.',
    })
  }
  read({
    name: 'get_review', title: 'Get review', input: getReviewSchema, output: getReviewOutputSchema, run: getReviewTool,
    description: `Read a full Monthly Review including live status, scope, coverage, totals, queue and receipts. This can be large.${reads ? ' For quick progress use get_review_status.' : ''} ${coverage} Actions stay in Backoffice.`,
  })
  read({
    name: 'get_observed_coverage', title: 'Get observed coverage', input: getObservedCoverageSchema,
    output: getObservedCoverageOutputSchema, run: getObservedCoverageTool,
    description: `Check statement coverage and observed bank activity dates for owned accounts and inclusive dates or one Monthly Review. Observed dates are not reconciliation. ${coverage}`,
  })
  read({
    name: 'get_review_receipts', title: 'Get review receipts', input: getReviewReceiptsSchema,
    output: getReviewReceiptsOutputSchema, run: getReviewReceiptsTool,
    description: 'Read audit receipts for one Monthly Review, newest first. Historical receipts do not establish current edit eligibility.',
  })
  const version = 'Combine only matching reviewId and readVersion. A truncated check is partial; narrow the scope.'
  read({
    name: 'get_review_status', title: 'Check Monthly Review progress', input: getReviewStatusSchema,
    output: getReviewStatusOutputSchema, run: getReviewStatusTool,
    description: `Check whether a Monthly Review is finished, what remains and the next decision. Read live vs saved status, statement evidence and bank totals by currency, not profit. ${coverage} ${version}`,
  }, reads)
  read({
    name: 'list_review_items', title: 'List Monthly Review decisions', input: listReviewItemsSchema,
    output: listReviewItemsOutputSchema, run: listReviewItemsTool,
    description: `Browse Monthly Review decisions by disposition (default OPEN), with group counts and signed totals. Use get_review_item for exact entries. A page is not an approval selection. ${version}`,
  }, reads)
  read({
    name: 'get_review_item', title: 'Inspect Monthly Review entries', input: getReviewItemSchema,
    output: getReviewItemOutputSchema, run: getReviewItemTool,
    description: `Read exact entries behind one Monthly Review decision with its type, key and version. Total covers the whole checked group, not this page. Split amounts are parents; never add children to parents. ${version}`,
  }, reads)
  register({
    name: 'preview_review_decision', title: 'Preview Monthly Review decision',
    input: previewReviewDecisionSchema, output: previewReviewDecisionOutputSchema,
    run: previewReviewDecisionTool,
    description: 'Preview one Monthly Review decision before changing it in Backoffice: set its disposition (defer, dismiss or reopen) or categorize the whole item to one category, optionally with a project. Uses the item reference from list_review_items or get_review_item. Shows before/after values, whole-item totals, counts, blockers and existing-rule winners. Writes nothing and saves no proposal; review the exact decision at the handoff link. A page or preview is never approval.',
    family: 'review', effect: 'simulate', approvalPaths: [], enabled: prepare,
  })
}
