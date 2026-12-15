import { LinkImportBodySchema } from '@/lib/domain/review-schemas'
import { linkReviewImport } from '@/lib/domain/review-service'
import { reviewAction } from '../../review-route'

export const POST = reviewAction(LinkImportBodySchema, (db, userId, id, body) => linkReviewImport(db, userId, id, body.importBatchId))
