import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { prisma } from '@/lib/prisma'
import { parsePreferences } from '@/types/preferences'

type PreferencesDb = Pick<PrismaClient, '$transaction'>
type PreferenceData = Record<string, unknown>

const MAX_ATTEMPTS = 4

function isUniqueConflict(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: string }).code === 'P2002'
}

async function withSerializableRetry<T>(
  db: PreferencesDb,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(operation, { isolationLevel: 'Serializable' })
    } catch (error) {
      const retryable = isSerializationConflict(error) || isUniqueConflict(error)
      if (!retryable || attempt === MAX_ATTEMPTS) throw error
    }
  }
}

function currentPreferences(raw: unknown): PreferenceData {
  const current = { ...parsePreferences(raw) } as PreferenceData
  delete current.businessType
  return current
}

export async function patchUserPreferences(
  userId: string,
  patch: Record<string, unknown>,
  db: PreferencesDb = prisma,
) {
  return withSerializableRetry(db, async (tx) => {
    const existing = await tx.userPreference.findUnique({ where: { userId } })
    const merged: PreferenceData = { ...currentPreferences(existing?.data), ...patch }

    // Null means the field was cleared, so remove it rather than storing JSON null.
    for (const key of Object.keys(merged)) {
      if (merged[key] === null) delete merged[key]
    }

    const row = await tx.userPreference.upsert({
      where: { userId },
      create: { userId, data: merged as Prisma.InputJsonValue },
      update: { data: merged as Prisma.InputJsonValue },
    })
    return { data: merged, businessType: row.businessType ?? null }
  })
}

export async function setDefaultPreferenceIfMissing(
  userId: string,
  key: string,
  value: unknown,
  db: PreferencesDb = prisma,
): Promise<unknown> {
  return withSerializableRetry(db, async (tx) => {
    const existing = await tx.userPreference.findUnique({ where: { userId } })
    const current = currentPreferences(existing?.data)
    if (current[key] !== undefined && current[key] !== null) return current[key]

    const merged = { ...current, [key]: value }
    await tx.userPreference.upsert({
      where: { userId },
      create: { userId, data: merged as Prisma.InputJsonValue },
      update: { data: merged as Prisma.InputJsonValue },
    })
    return value
  })
}
