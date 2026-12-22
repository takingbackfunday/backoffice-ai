import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'

// Historical DDL is immutable. Changing one of these files must not silently
// extend its exception to new SQL.
const historical = new Map([
  ['prisma/migrations/20261214000000_baseline/migration.sql', '29a1f8c514edf103caf765dcd2362b94a82274ed840d37786bab5ccbde67a046'],
  ['prisma/migrations/20261221000100_add_project_fks/migration.sql', '658da0a55add2a00bf71a67d7f9e0666fc0b4ed76d7e0a7af3dfb5406f003619'],
  ['prisma/migrations/20261221000200_rename_workspace_columns/migration.sql', '0caafb85e40c39f168759d63f3ff26acc2780fa73c7a7adc19542fe92e831fa7'],
  ['docs/sql/phase-one-prod-expand.sql', 'f2237fd13b0785e265a54ac15f2097f7d7e215328326f63f5871748934b2ef26'],
  ['docs/sql/checkpoint-d-prod-expand.sql', 'b6ecfca944bf9eb443cb535b9520e6368f326ed57a952dd44d21a999b8d384a3'],
  ['docs/sql/workspace-accounting-role-expand.sql', '083c975bf608517df565bcec66dd5fe4e2beaed3b1dcc50b154df0ba38b908a7'],
])

// Per-file ceilings for transition DTOs, compatibility tests, historical
// formats and unrelated uses. New tokens require explicit review.
const allowed = JSON.parse(readFileSync(new URL('./project-naming-allowlist.json', import.meta.url), 'utf8'))
function fail(path, message) {
  console.error(`${path}: ${message}`)
  process.exitCode = 1
}

const schema = 'prisma/schema.prisma'
const prisma = readFileSync(schema, 'utf8').replace(/\/\/.*$/gm, '')
if (/^\s*(?:model\s+Workspace\b|enum\s+WorkspaceType\b|\w*workspaceIds?\s+\w+)/im.test(prisma) ||
    /@{1,2}map\s*\(\s*"(?:Workspace|\w*workspaceIds?)"/i.test(prisma)) {
  fail(schema, 'Use Project, ProjectType and projectId.')
}

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8' })
for (const path of files.split('\0')) {
  if (!path || !existsSync(path)) continue
  if (/^(prisma\/migrations|docs\/sql)\//.test(path)) {
    const sql = readFileSync(path, 'utf8')
    if (historical.has(path)) {
      if (createHash('sha256').update(sql).digest('hex') !== historical.get(path)) fail(path, 'Historical SQL changed.')
    } else if (/"(?:Workspace|\w*workspaceIds?)"/i.test(sql)) fail(path, 'Use "Project" and "projectId".')
    continue
  }
  if (!/\.[cm]?[jt]sx?$/.test(path) || path === 'scripts/check-project-naming.mjs') continue
  const counts = new Map()
  for (const [token] of readFileSync(path, 'utf8').matchAll(/\b\w*workspace\w*\b/gi)) {
    if (path === 'src/components/review/review-workspace.tsx' && token === 'ReviewWorkspace') continue
    counts.set(token, (counts.get(token) ?? 0) + 1)
  }
  for (const [token, count] of counts) {
    if (count > (allowed[path]?.[token] ?? 0)) fail(path, `New legacy name ${token}; use Project terminology.`)
  }
}
if (!process.exitCode) console.log('Project naming check passed.')
