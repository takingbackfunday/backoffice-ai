import { prisma } from '@/lib/prisma'
import { ledgerChangeSets } from './service'

export const changeSets = ledgerChangeSets(prisma)
