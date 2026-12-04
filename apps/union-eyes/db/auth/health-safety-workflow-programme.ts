/** Preserving0084 and additive current producers have distinct, source-bound installation phases. */
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {parseSql} from '../../scripts/lib/sql-census/parse'
import {projectCurrentCompilerSecurity,type CurrentFunctionDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {projectFunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
import {HS_SCOPED_SQL_SHA256} from './health-safety-incident-programme'
import {compileHealthSafetyIncidentAuthoritySql,HS_FUNCTIONS,HS_CURRENT_FUNCTIONS} from './health-safety-incident-authority'
import {compileHealthSafetyWorkflowInstallationSql} from './health-safety-workflow-authority'
import {healthSafetyWorkflowCurrentFunctions} from './health-safety-workflow-current-contract'
import {currentFunctionProfileSql} from './current-function-profile'
import {preservingSchemaCreateHandoff} from './installer-owner-context'
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {compileFormalPersonIdentitySql} from './formal-person-identity'
import {compileCaseDomainSupportSql} from './case-primary-domain-guards'
import {assertHealthSafetyWorkflowSourceEpoch} from './health-safety-workflow-source-pins'
const sha=(text:string)=>createHash('sha256').update(text).digest('hex')
const normalize=(fn:CurrentFunctionDescriptor)=>({...fn,executeAcl:[...fn.executeAcl].sort((a,b)=>a.role.localeCompare(b.role))})
const signature='public.ue_hs_case_authorized(uuid,uuid,text,text)'
/** Extract old bodies only from immutable0081, never from the changing current case compiler. */
export async function immutableHealthSafetyCoreReference(scoped=readFileSync(new URL('../migrations-cache/0081_health_safety_case_boundary_rls.sql',import.meta.url),'utf8')){
 if(sha(scoped)!==HS_SCOPED_SQL_SHA256)throw Error('Immutable0081 H&S reference bytes differ')
 const begin='-- BEGIN HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM',end='-- END HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM'
 if(scoped.split(begin).length!==2||scoped.split(end).length!==2)throw Error('Exact immutable0081 H&S source boundary required')
 const programme=scoped.slice(scoped.indexOf(begin)+begin.length,scoped.indexOf(end)).trim()
 if(sha(programme)!=='fffd1394e8ca6252ebee0c11358a5d2ff9d17a175bb0c008752ad99416d72f1a')throw Error('Exact immutable0081 H&S programme digest differs')
 const profiles=(await projectCurrentCompilerSecurity([programme])).functions
 const headers=await projectFunctionExecutionAttributes([programme])
 if(profiles.length!==7||headers.length!==7||profiles.some(fn=>!HS_FUNCTIONS.some(expected=>expected.name===fn.name)))throw Error('Immutable0081 H&S complete function census differs')
 return {programme,profiles,headers}
}
/** Requires actual final117 helpers. No old0081 producer or old-body precondition is emitted fresh. */
export async function compileHealthSafetyWorkflowCurrentSql(){
 await healthSafetyWorkflowCurrentFunctions()
 const programme=compileHealthSafetyWorkflowCurrentInstallationSql()
 const projected=(await projectCurrentCompilerSecurity([programme])).functions
 if(projected.length!==15)throw Error('Exactly15 effective additive H&S function producers required')
 return programme
}
/** Central sync compiler interface, pinned to the actual effective117 source programme and final15 bodies. */
export function compileHealthSafetyWorkflowCurrentInstallationSql(){
 const programme=compileHealthSafetyIncidentAuthoritySql()+'\n'+compileHealthSafetyWorkflowInstallationSql()
 assertHealthSafetyWorkflowSourceEpoch([compileFormalPersonIdentitySql(),compileCaseDomainSupportSql()],programme)
 return programme
}
/** Scoped0084 follows platform117 AND scoped0081. Platform118 alone cannot install this phase. */
export async function compileHealthSafetyWorkflowForwardProgrammeSql(){
 compileHealthSafetyWorkflowCurrentInstallationSql()
 const final=await healthSafetyWorkflowCurrentFunctions(),old=await immutableHealthSafetyCoreReference()
 const current=HS_CURRENT_FUNCTIONS as CurrentFunctionDescriptor[]
 for(const prior of old.profiles){
  const next=current.find(fn=>fn.signature===prior.signature)
  if(!next)throw Error('Complete old H&S function identity must be retained')
  const omitBody=(fn:CurrentFunctionDescriptor)=>{const {bodyDigest,...metadata}=normalize(fn);void bodyDigest;return metadata}
  if(prior.signature===signature){
   if(!isDeepStrictEqual(omitBody(prior),omitBody(next))||prior.bodyDigest===next.bodyDigest)throw Error('Only the reviewed final117 H&S case body may change')
  }else if(!isDeepStrictEqual(normalize(prior),normalize(next)))throw Error('Immutable0081 unrelated H&S function changed: '+prior.signature)
 }
 const parsed=await parseSql(compileHealthSafetyIncidentAuthoritySql())
 if(!parsed.ok)throw Error('Current H&S authority SQL must parse')
 const creates=parsed.statements.flatMap((node,index)=>node.CreateFunctionStmt?.funcname?.map((part:{String?:{sval?:string}})=>part.String?.sval).join('.')==='public.ue_hs_case_authorized'?[parsed.texts[index]]:[])
 if(creates.length!==1||!creates[0].startsWith('CREATE FUNCTION public.ue_hs_case_authorized('))throw Error('Exact qualified final H&S case producer required')
 const replacement=creates[0].replace(/^CREATE FUNCTION /,'CREATE OR REPLACE FUNCTION ')+';'
 const handoff=preservingSchemaCreateHandoff(CASE_AUTHORITY_READER_ROLE,'ue.hsworkflow_forward.install_topology')
 const shared=final.filter(fn=>!HS_FUNCTIONS.some(own=>own.name===fn.name)&&!fn.name.startsWith('ue_hs_'))
 if(shared.length!==6)throw Error('Complete final H&S shared helper profiles required')
 return `-- Scoped0084: exact old0081 profiles, final117 helpers, preserving case-body replacement, then new workflow installation.
 ${currentFunctionProfileSql(old.profiles,'hs_workflow_old_profiles')}
 ${currentFunctionProfileSql(shared,'hs_workflow_shared_profiles')}
 ${handoff.prepare}
 ${replacement}
 ${handoff.restore}
 ${currentFunctionProfileSql(current,'hs_workflow_upgraded_profiles')}
 -- BEGIN HEALTH_SAFETY_WORKFLOW_PROGRAM
 ${compileHealthSafetyWorkflowInstallationSql()}
 -- END HEALTH_SAFETY_WORKFLOW_PROGRAM`
}
/** One atomic preserving migration statement; the fresh/current policy producer stays direct and additive. */
export async function compileHealthSafetyWorkflowForwardSql(){
 const programme=await compileHealthSafetyWorkflowForwardProgrammeSql()
 if(programme.includes('$hs_workflow_forward_program$'))throw Error('Exact H&S forward programme delimiter required')
 return `-- Scoped0084 follows all platform dependencies, including final117, and immutable scoped0081.
DO $hs_workflow_forward$ BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'ue_hs_%') THEN RAISE EXCEPTION 'Partial H&S installation requires reconciliation';END IF;
  -- Declaration-only bootstrap phase; no functioning capability or journal qualification is implied.
  RETURN;
 END IF;
 EXECUTE $hs_workflow_forward_program$
${programme}
$hs_workflow_forward_program$;
END $hs_workflow_forward$;
`
}
