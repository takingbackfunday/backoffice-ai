import { prisma } from '@/lib/prisma'
import { depositService } from './service'

export const deposits = depositService(prisma)
