import { prisma } from '@/lib/prisma'
import { createFixedAssetService } from './service'

export const fixedAssets = createFixedAssetService(prisma)
