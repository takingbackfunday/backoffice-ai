import { CategoryBatchCommitBodySchema } from '@/lib/domain/review-schemas'
import { commitCategoryGroup } from '@/lib/domain/category-batch'
import { reviewAction } from '../../../review-route'

export const POST = reviewAction(CategoryBatchCommitBodySchema, commitCategoryGroup)
