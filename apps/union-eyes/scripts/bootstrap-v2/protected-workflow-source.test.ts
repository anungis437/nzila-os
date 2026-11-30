/** Actual current producer closure; source capture is not institutional or runtime qualification. */
import { expect, it } from 'vitest'
import path from 'node:path'
import { protectedWorkflowSourcePaths } from './protected-workflow-source'
const root=path.resolve(__dirname,'../../../..')
it('binds actual documentary/adjudication policy, command, native programme and mounted UI sources',()=>{
 const files=protectedWorkflowSourcePaths(root)
 for(const relative of [
  'scripts/bootstrap-v2/protected-workflow-source.ts','scripts/bootstrap-v2/workflow-source-families.ts',
  'db/auth/case-decision-guards.ts','db/auth/case-decision-json-source.ts',
  'db/migrations-platform/0120_case_disposition_adjudicability.sql',
  'lib/procedural-rules/case-workflow.ts','lib/procedural-rules/case-source.ts',
  'lib/procedural-rules/definition-schema.ts','lib/procedural-rules/client/model.ts',
  'lib/deadline-engine/deadline-day.ts','lib/api/crud-factory.ts',
  'app/api/arbitrations/route.ts','app/api/arbitrations/[id]/route.ts','app/api/grievances/[id]/status/route.ts',
  'components/procedure/adjudication-referral-console.tsx','components/procedure/representation-console.tsx',
  'components/procedure/rule-administration-console.tsx','components/procedure/controls.tsx',
  'components/grievances/grievance-detail-console.tsx',
 ])expect(files,relative).toContain('apps/union-eyes/'+relative)
 expect(files).toEqual([...new Set(files)].sort())
 expect(files.some(file=>file.includes('/__tests__/')||/\.(?:test|spec)\./.test(file))).toBe(false)
})
