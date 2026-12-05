import { prisma } from '@/lib/prisma'
import { statementRoleBatches } from './role-batch'

export const roleBatches = statementRoleBatches(prisma)
