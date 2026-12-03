import {readFileSync} from 'node:fs'
import {describe,expect,it} from 'vitest'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {compileCaseDomainSupportSql} from './case-primary-domain-guards'
import {compileFormalPersonIdentitySql} from './formal-person-identity'
import {healthSafetyWorkflowCurrentFunctions} from './health-safety-workflow-current-contract'
import {assertHealthSafetyWorkflowSourceEpoch} from './health-safety-workflow-source-pins'
import {immutableHealthSafetyCoreReference,compileHealthSafetyWorkflowCurrentSql,compileHealthSafetyWorkflowCurrentInstallationSql,compileHealthSafetyWorkflowForwardSql} from './health-safety-workflow-programme'
describe('distinct immutable and current H&S source phases',()=>{
 it('derives all seven immutable0081 full profiles and headers from exact frozen bytes',async()=>{
  const reference=await immutableHealthSafetyCoreReference()
  expect(reference.profiles).toHaveLength(7);expect(reference.headers).toHaveLength(7)
  expect(reference.profiles.find(fn=>fn.name==='ue_hs_case_authorized')).toMatchObject({bodyDigest:'b8d1a8ef93001b9001607552d3bbd40a077b71b4e79d4799f169c90faf786a37',owner:'nzila_auth_org_authority_reader',definer:true,config:['search_path=pg_catalog']})
 })
 it('refuses changed immutable source bytes before deriving any old profile',async()=>{
  const source=readFileSync(new URL('../migrations-cache/0081_health_safety_case_boundary_rls.sql',import.meta.url),'utf8')
  await expect(immutableHealthSafetyCoreReference(source+'\n')).rejects.toThrow('Immutable0081 H&S reference bytes differ')
  await expect(immutableHealthSafetyCoreReference(source.replace('SECURITY DEFINER','SECURITY INVOKER'))).rejects.toThrow('Immutable0081 H&S reference bytes differ')
 })
 it('binds all four fixed117 helpers and produces one exact additive15 programme plus a strict preserving forward phase',async()=>{
  expect(await healthSafetyWorkflowCurrentFunctions()).toHaveLength(21)
  const current=await compileHealthSafetyWorkflowCurrentSql(),forward=await compileHealthSafetyWorkflowForwardSql()
  expect(compileHealthSafetyWorkflowCurrentInstallationSql()).toBe(current)
  expect((await projectCurrentCompilerSecurity([current])).functions).toHaveLength(15)
  expect(current).not.toContain('CREATE OR REPLACE FUNCTION')
  expect(forward.match(/CREATE OR REPLACE FUNCTION public\.ue_hs_case_authorized\(/g)).toHaveLength(1)
  expect(forward).toContain('hs_workflow_old_profiles');expect(forward).toContain('hs_workflow_shared_profiles')
 })
 it('refuses stale shared or effective source bytes before the sync compiler can publish a programme',()=>{
  const shared=[compileFormalPersonIdentitySql(),compileCaseDomainSupportSql()],current=compileHealthSafetyWorkflowCurrentInstallationSql()
  expect(()=>assertHealthSafetyWorkflowSourceEpoch(shared,current)).not.toThrow()
  expect(()=>assertHealthSafetyWorkflowSourceEpoch([shared[0]+'\n',shared[1]],current)).toThrow('source epoch differs')
  expect(()=>assertHealthSafetyWorkflowSourceEpoch(shared,current+'\n')).toThrow('source epoch differs')
 })
})
