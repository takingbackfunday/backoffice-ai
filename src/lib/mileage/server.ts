import { prisma } from '@/lib/prisma'
import { createMileageService } from './service'

export const mileage = createMileageService(prisma)
