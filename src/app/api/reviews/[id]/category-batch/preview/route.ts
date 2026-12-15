import { CategoryBatchPreviewBodySchema } from '@/lib/domain/review-schemas'
import { previewCategoryGroup } from '@/lib/domain/category-batch'
import { reviewAction } from '../../../review-route'

export const POST = reviewAction(CategoryBatchPreviewBodySchema, previewCategoryGroup)
