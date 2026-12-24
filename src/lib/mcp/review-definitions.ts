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
import {
  applyReviewDecisionSchema, applyReviewDecisionOutputSchema,
  requestReviewConfirmationSchema, requestReviewConfirmationOutputSchema,
} from './review-apply-schemas'
import { applyReviewDecisionTool, requestReviewConfirmationTool } from './review-apply'
import type { ToolContext } from './tool-context'

type ReviewRead<S extends z.ZodType> = {
  name: string
  title: string
  description: string
  input: S
  output: z.ZodType
  // Third argument (SDD sdd-m4-review-act §1): existing handlers ignore it;
  // M4 act handlers read the verified OAuth client id from it.
  run: (userId: string, input: z.output<S>, toolContext: ToolContext) => Promise<unknown>
}

export function registerReviewTools(register: <S extends z.ZodType>(spec: ReviewRead<S> & {
  family: 'review'
  effect: 'read' | 'simulate' | 'store proposal' | 'apply'
  approvalPaths: readonly ('app' | 'elicitation' | 'owner-stated')[]
  enabled: boolean
}) => void, closeEnabled: boolean) {
  const handoff = mcpReviewHandoffEnabled()
  const reads = handoff && process.env.MCP_REVIEW_READS_ENABLED === '1'
  const prepare = handoff && reads && process.env.MCP_REVIEW_PREPARE_ENABLED === '1'
  const act = handoff && reads && prepare && process.env.MCP_REVIEW_APPLY_ENABLED === '1'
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
  register({
    name: 'request_review_confirmation', title: 'Request Monthly Review approval',
    input: requestReviewConfirmationSchema, output: requestReviewConfirmationOutputSchema,
    run: requestReviewConfirmationTool,
    description: 'Request attended approval for one Monthly Review decision: set its disposition (defer, dismiss or reopen) or categorize the whole item to one category, optionally with a project. Uses the item reference from list_review_items or get_review_item and the same action as preview_review_decision; recomputes the exact preview and refuses a decision that is not ready. Saves only a pending approval request that expires in 10 minutes; nothing is applied until the owner approves it in Backoffice. A request is never approval.',
    family: 'review', effect: 'store proposal', approvalPaths: ['app'], enabled: act,
  })
  register({
    name: 'apply_review_decision', title: 'Apply Monthly Review decision',
    input: applyReviewDecisionSchema, output: applyReviewDecisionOutputSchema,
    run: applyReviewDecisionTool,
    description: 'Apply one Monthly Review decision exactly as approved in Backoffice: set its disposition (defer, dismiss or reopen) or categorize the whole item to one category, optionally with a project, using the confirmation id from the approval step and one idempotency key. Revalidates the approved preview against current facts and applies once through the web domain services, returning a receipt. Refuses when approval is missing, declined, expired, used, from another client, or when facts changed since approval. Saves no rule.',
    family: 'review', effect: 'apply', approvalPaths: ['app'], enabled: act,
  })
}
