import { prisma } from '@/lib/prisma'
import { propertyChanges as createPropertyChanges } from './service'

export const propertyChanges = createPropertyChanges(prisma)
