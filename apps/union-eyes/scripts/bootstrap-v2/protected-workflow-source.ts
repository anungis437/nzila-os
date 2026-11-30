/** Capture complete owned server producer folders, including imported immutable JSON assets. */
import { readdirSync } from 'node:fs'
import path from 'node:path'

const directories = [
  'apps/union-eyes/db/auth',
  'apps/union-eyes/lib/authority',
  'apps/union-eyes/lib/health-safety',
  'apps/union-eyes/lib/institution-exit',
  'apps/union-eyes/lib/representation-workflows',
  'apps/union-eyes/lib/procedural-rules',
  'apps/union-eyes/lib/deadline-engine',
  'apps/union-eyes/components/procedure',
  'apps/union-eyes/app/api/arbitrations',
  'apps/union-eyes/lib/external-resource-read',
  'apps/union-eyes/lib/support-access',
  'apps/union-eyes/app/api/institution-exit',
  'apps/union-eyes/app/api/health-safety',
  'apps/union-eyes/app/api/grievances',
  'apps/union-eyes/app/api/admin/member-identity-reviews',
  'apps/union-eyes/app/api/admin/support-access',
] as const

export function protectedWorkflowSourcePaths(root: string): string[] {
  const files = new Set<string>()
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative + '/' + entry.name
      if (entry.isSymbolicLink()) throw Error('UE_PROTECTED_WORKFLOW_SOURCE_SYMLINK_REFUSED:' + name)
      if (entry.isDirectory()) {
        if (!['__tests__','__fixtures__'].includes(entry.name)) walk(name)
      } else if (entry.isFile() && /\.(?:tsx?|json)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) files.add(name)
    }
  }
  directories.forEach(walk)
  files.add('apps/union-eyes/scripts/bootstrap-v2/protected-workflow-source.ts')
  files.add('apps/union-eyes/scripts/bootstrap-v2/workflow-source-families.ts')
  files.add('apps/union-eyes/backend/auth_core/directory_identity.py')
  files.add('apps/union-eyes/backend/auth_core/external_packet_models.py')
  files.add('apps/union-eyes/db/schema/external-packet-schema.ts')
  files.add('apps/union-eyes/db/migrations-platform/0114_external_packet_purpose.sql')
  files.add('apps/union-eyes/db/migrations-platform/0120_case_disposition_adjudicability.sql')
  files.add('apps/union-eyes/lib/api/crud-factory.ts')
  files.add('apps/union-eyes/components/grievances/grievance-detail-console.tsx')
  for (const entry of readdirSync(path.join(root, 'tooling/scripts/lib'), { withFileTypes: true })) {
    if (/^(?:union-eyes-|ue-v2-|ue-managed-pg16-|ue-observed-forward-)/.test(entry.name) && /\.(?:ts|mjs)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) {
      if (!entry.isFile()) throw Error('UE_PROTECTED_WORKFLOW_TOOL_SOURCE_FILE_REQUIRED:' + entry.name)
      files.add('tooling/scripts/lib/' + entry.name)
    }
  }
  files.add('tooling/scripts/run-union-eyes-drizzle-bootstrap.mjs')
  files.add('tooling/scripts/prove-ue-v2-forward-upgrade.cts')
  files.add('apps/union-eyes/lib/operations/catalog-admission-core.mjs')
  files.add('apps/union-eyes/lib/operations/canonical-catalog-admission.ts')
  return [...files].sort()
}
