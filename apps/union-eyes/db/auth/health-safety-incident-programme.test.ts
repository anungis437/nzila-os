import {readFileSync} from 'node:fs'
import {describe,expect,it} from 'vitest'
import {compileHealthSafetyIncidentPostAuthSql,healthSafetyProgrammeFromMigrationSources} from './health-safety-incident-programme'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {HS_CURRENT_FUNCTIONS} from './health-safety-incident-authority'
import {immutableHealthSafetyCoreReference} from './health-safety-workflow-programme'
const declaration=readFileSync(new URL('../migrations-platform/0111_health_safety_case_boundary.sql',import.meta.url),'utf8')
const scoped=readFileSync(new URL('../migrations-cache/0081_health_safety_case_boundary_rls.sql',import.meta.url),'utf8')
describe('exact H&S declaration and post-auth migration source producer',()=>{
 it('preserves the exact old additive identities while refusing old0081 as the changed current117 programme',async()=>{
  const reference=await immutableHealthSafetyCoreReference(),sql=reference.programme,projected=await projectCurrentCompilerSecurity([sql])
  expect(projected.functions.map(fn=>fn.signature).sort()).toEqual(HS_CURRENT_FUNCTIONS.map(fn=>fn.signature).sort())
  expect(sql).not.toContain('CREATE OR REPLACE FUNCTION')
  expect(()=>compileHealthSafetyIncidentPostAuthSql()).toThrow('Exact current H&S source and immutable post-auth migration programme differ')
 })
 it.each([
  ['declaration bytes',declaration+'\n',scoped],
  ['scoped bytes',declaration,scoped+'\n'],
  ['hidden early function',declaration+'\nCREATE FUNCTION public.unreviewed() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;',scoped],
  ['narrow predicate replacement',declaration,scoped.replace("public.ue_hs_incident_authorized(organization_id,id,'case:read_third_party_restricted')",'true')],
  ['removed boundary',declaration,scoped.replace('-- END HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM','')],
 ])('refuses %s before publishing a current programme',(_label,tableSource,authoritySource)=>{
  expect(()=>healthSafetyProgrammeFromMigrationSources(tableSource,authoritySource)).toThrow('Exact reviewed H&S migration source bytes differ')
 })
})
