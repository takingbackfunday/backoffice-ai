import { prisma } from '@/lib/prisma'
import { createEscrowService } from './escrow-service'

export const escrow = createEscrowService(prisma)
