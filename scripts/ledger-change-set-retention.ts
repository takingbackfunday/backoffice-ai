import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma/client'
import { ledgerChangeSets } from '@/lib/finance/ledger-change-sets/service'

async function main() {
  const [command, userId, confirmation, accessRevoked, ...extra] = process.argv.slice(2)
  const retire = command === 'retire-due' && process.argv.length === 3
  const erase = command === 'erase-owner' && /^user_[a-zA-Z0-9]{1,120}$/.test(userId ?? '')
    && confirmation === `--confirm-owner=${userId}` && accessRevoked === '--access-revoked-and-drained' && !extra.length
  if (!retire && !erase) {
    throw new Error('Usage: retire-due | erase-owner <Clerk ID> --confirm-owner=<same ID> --access-revoked-and-drained')
  }

  const connectionString = process.env.C2_RETENTION_DATABASE_URL
  if (!connectionString || !/^postgres(?:ql)?:\/\//.test(connectionString)) {
    throw new Error('Set C2_RETENTION_DATABASE_URL explicitly for the approved database target.')
  }
  // Do not use the app singleton, its logging, or a fallback DB environment variable.
  let db: PrismaClient | undefined
  try {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) })
    const sets = ledgerChangeSets(db)
    const result = retire ? await sets.retireDue() : await sets.eraseOwner(userId)
    console.log(JSON.stringify(result))
  } catch {
    throw new Error('C2 maintenance failed. Check the target and schema before retrying.')
  } finally {
    await db?.$disconnect().catch(() => undefined)
  }
}

main().catch(error => {
  // Only print operator-safe messages, never DB connection details or record data.
  console.error(error instanceof Error ? error.message : 'C2 maintenance failed.')
  process.exitCode = 1
})
