/**
 * Writes the six-table support-grant policy context and policy artifact that the native
 * operational-controls and authority-platform-kind suites load (db/__tests__/support-grant-native-policy-context.ts).
 *
 * Both files are projections of the current whole-source constructor inputs: the checked-in plan,
 * the current security programmes and the generated whole-source policy/geometry contracts, scoped
 * to SUPPORT_GRANT_POLICY_TABLES. Nothing is read from a database. The native job runs these suites
 * on clones of the canonical current installation, which already carries every source policy, so the
 * context declares no forward policy supplement.
 *
 * Usage: node --import tsx tooling/scripts/write-ue-support-policy-context.ts --out <new directory>
 * With GITHUB_ENV set, the four UE_SUPPORT_POLICY_* variables are appended to it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { currentSecuritySourceInputs, loadCurrentSecurityPlan } from './lib/union-eyes-current-security-programs'
import { loadCompleteCompanionSourceContext, scopeCompleteCompanionSourceContext } from './lib/union-eyes-companion-source-context'
import { planCanonicalOwnership } from './lib/union-eyes-current-security-installer'
import { SUPPORT_GRANT_POLICY_TABLES } from '../../apps/union-eyes/db/auth/support-grant-authority'
import { parseSql } from '../../apps/union-eyes/scripts/lib/sql-census/parse'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sha256 = (bytes: string) => createHash('sha256').update(bytes).digest('hex')

async function activationStatements(programmes: readonly string[]) {
  const selected = new Set<string>(SUPPORT_GRANT_POLICY_TABLES), activation: string[] = []
  for (const programme of programmes) {
    const parsed = await parseSql(programme)
    if (!parsed.ok) throw new Error('Complete source activation programme parse required')
    for (const [index, node] of parsed.statements.entries()) {
      if (node.GrantStmt?.objtype === 'OBJECT_TABLE') {
        const objects = node.GrantStmt.objects.map((object: { RangeVar?: { schemaname?: string; relname?: string } }) =>
          object.RangeVar?.schemaname + '.' + object.RangeVar?.relname) as string[]
        if (!objects.some(name => selected.has(name))) continue
        if (objects.some(name => !selected.has(name))) throw new Error('Mixed-scope source activation refused')
        activation.push(parsed.texts[index])
      }
      if (node.AlterTableStmt) {
        const statement = node.AlterTableStmt
        if (!selected.has(statement.relation.schemaname + '.' + statement.relation.relname)) continue
        const kinds = statement.cmds.map((command: { AlterTableCmd: { subtype: string } }) => command.AlterTableCmd.subtype) as string[]
        if (kinds.every(kind => ['AT_EnableRowSecurity', 'AT_ForceRowSecurity'].includes(kind))) activation.push(parsed.texts[index])
      }
    }
  }
  const scope = [...SUPPORT_GRANT_POLICY_TABLES]
  const ownership = planCanonicalOwnership({ tables: scope.map(name => ({ name })) } as Parameters<typeof planCanonicalOwnership>[0],
    scope.map(name => ({ schema: name.split('.')[0], table: name.split('.')[1], relkind: 'r', owner: 'postgres' })), [], 'postgres').statements
  return [...ownership, ...activation]
}

async function main() {
  const index = process.argv.indexOf('--out'), out = index >= 0 ? process.argv[index + 1] : undefined
  if (!out || !path.isAbsolute(out) || existsSync(out)) throw new Error('usage: --out <new absolute directory>')
  const plan = loadCurrentSecurityPlan(root)
  const inputs = await currentSecuritySourceInputs(plan, { postgresMajor: 16 })
  const whole = await loadCompleteCompanionSourceContext(plan, inputs.sourcePrograms, inputs.physicalProgrammes, inputs.policyTables)
  const scoped = await scopeCompleteCompanionSourceContext(whole, SUPPORT_GRANT_POLICY_TABLES)
  const context = {
    programmes: scoped.programmes, scope: [...SUPPORT_GRANT_POLICY_TABLES], tables: scoped.tables, ownerTopology: scoped.ownerTopology,
    forwardActivationStatements: await activationStatements(scoped.programmes), forwardAdditionalStatements: [] as string[],
  }
  const contextBytes = JSON.stringify(context, null, 2) + '\n', artifactBytes = scoped.policyArtifactBytes
  mkdirSync(out, { recursive: true, mode: 0o700 })
  const contextFile = path.join(out, 'support-policy-context.json'), artifactFile = path.join(out, 'support-policy-artifact.json')
  writeFileSync(contextFile, contextBytes, { mode: 0o600, flag: 'wx' })
  writeFileSync(artifactFile, artifactBytes, { mode: 0o600, flag: 'wx' })
  const environment = {
    UE_SUPPORT_POLICY_CONTEXT_PATH: contextFile, UE_SUPPORT_POLICY_CONTEXT_SHA256: sha256(readFileSync(contextFile, 'utf8')),
    UE_SUPPORT_POLICY_ARTIFACT_PATH: artifactFile, UE_SUPPORT_POLICY_ARTIFACT_SHA256: sha256(readFileSync(artifactFile, 'utf8')),
  }
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, Object.entries(environment).map(([key, value]) => key + '=' + value).join('\n') + '\n')
  console.log(JSON.stringify({ scope: context.scope, programmes: context.programmes.length, activationStatements: context.forwardActivationStatements.length, ...environment }))
}

main().catch(error => { console.error(error); process.exitCode = 1 })
