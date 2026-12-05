import { prisma } from '@/lib/prisma'
import { allocationBatchService } from './allocation-batches'

export const allocationBatches = allocationBatchService(prisma)
