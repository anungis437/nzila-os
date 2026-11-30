/** Separate additive fresh-source producer. The preserving0115 migration remains the sole forward-upgrade constructor. */
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import type {PhysicalGuardContract} from './physical-guard-catalog'
import {OPERATIONAL_PREAUTH_GUARDS} from './operational-controls-authority'
import {compileSupportGrantAuthoritySql,SUPPORT_GRANT_WRITE_BODY,SUPPORT_GRANT_AUDIT_IMMUTABLE_BODY,SUPPORT_GRANT_OLD_FUNCTIONS,SUPPORT_GRANT_FINAL_FUNCTIONS,supportGrantProfileCheck} from './support-grant-authority'
const sourcePath='apps/union-eyes/db/migrations-platform/0115_support_grant_authority_closure.sql'
export const SUPPORT_GRANT_FORWARD_SQL_SHA256='d7e629e5392f2d39b0479619092bb7d3a46d2decca8f133f75ee2146a3952d73'
/** Central assembly replaces the predecessor's two-function contract with this exact incident-only remainder. */
export const SUPPORT_GRANT_PREDECESSOR_INCIDENT_GUARD:PhysicalGuardContract={...OPERATIONAL_PREAUTH_GUARDS,
 functions:OPERATIONAL_PREAUTH_GUARDS.functions.filter(fn=>fn.name==='ue_operational_incident_guard'),
 tables:['ue_operational_incidents'],triggers:OPERATIONAL_PREAUTH_GUARDS.triggers.filter(trigger=>trigger.function_name==='ue_operational_incident_guard')}
/** Final invoker functions are pre-auth physical guards, never duplicated by the post-auth companion. */
export const SUPPORT_GRANT_FINAL_PREAUTH_GUARDS:PhysicalGuardContract={source:'apps/union-eyes/db/auth/support-grant-fresh-source.ts',references:[{path:sourcePath,sha256:SUPPORT_GRANT_FORWARD_SQL_SHA256}],
 tables:['ue_support_access_grants','audit_logs'],exclusiveTriggers:false,
 functions:[{name:'ue_support_grant_write_lock',body:SUPPORT_GRANT_WRITE_BODY,returns:'trigger',args:'',volatility:'v',language:'plpgsql',path:'pg_catalog',callable:false},
  {name:'ue_support_grant_audit_immutable',body:SUPPORT_GRANT_AUDIT_IMMUTABLE_BODY,returns:'trigger',args:'',volatility:'v',language:'plpgsql',path:'pg_catalog',callable:false}],constraints:[],
 triggers:[...OPERATIONAL_PREAUTH_GUARDS.triggers.filter(trigger=>trigger.function_name==='ue_support_grant_write_lock'),
 {table_name:'ue_support_access_grants',name:'ue_support_grant_no_delete',function_name:'ue_support_grant_write_lock',tgtype:11,tgdeferrable:false,tginitdeferred:false,args_hex:'',definition:'CREATE TRIGGER ue_support_grant_no_delete BEFORE DELETE ON public.ue_support_access_grants FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_write_lock()'},
 {table_name:'audit_logs',name:'ue_support_grant_audit_immutable',function_name:'ue_support_grant_audit_immutable',tgtype:27,tgdeferrable:false,tginitdeferred:false,args_hex:'',definition:'CREATE TRIGGER ue_support_grant_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_audit_immutable()'}]}
/** Exact marked source text is checked before extracting final additive definitions and narrow grants/policies. */
export function compileSupportGrantFreshPostAuthSql(){
 const migration=readFileSync(new URL('../migrations-platform/0115_support_grant_authority_closure.sql',import.meta.url),'utf8')
 if(createHash('sha256').update(migration).digest('hex')!==SUPPORT_GRANT_FORWARD_SQL_SHA256)throw Error('Frozen reviewed0115 forward source changed')
 const begin='-- BEGIN SUPPORT_GRANT_AUTHORITY_PROGRAM',end='-- END SUPPORT_GRANT_AUTHORITY_PROGRAM',whole=compileSupportGrantAuthoritySql()
 if(migration.split(begin).length!==2||migration.split(end).length!==2||migration.slice(migration.indexOf(begin)+begin.length,migration.indexOf(end)).trim()!==whole.trim())throw Error('Exact immutable0115 fresh-source reference differs: '+sourcePath)
 const start=whole.indexOf(' -- BEGIN SUPPORT_GRANT_INSTALLATION'),finish=whole.indexOf(' -- END SUPPORT_GRANT_INSTALLATION',start)
 if(start<0||finish<0)throw Error('Exact0115 reviewed installation boundary absent')
 let programme=whole.slice(start,finish)
 const functions=[...programme.matchAll(/CREATE(?: OR REPLACE)? FUNCTION public\.([a-z_]+)\(/g)]
 const names=['ue_support_grant_write_lock','ue_support_diagnostic_snapshot','ue_support_grant_audit_guard','ue_support_grant_audit_immutable']
 if(functions.length!==4||functions.some((match,index)=>match[1]!==names[index]))throw Error('Exact0115 final function source order differs')
 const tableGrants=programme.indexOf('\n GRANT SELECT(',functions[3].index)
 if(tableGrants<0)throw Error('Exact0115 final function/table grant boundary absent')
 const chunks=functions.map((match,index)=>programme.slice(match.index,index===3?tableGrants:functions[index+1].index))
 if(chunks.filter(chunk=>chunk.startsWith('CREATE OR REPLACE FUNCTION')).length!==2)throw Error('Exact two preserving function preimages required')
 // Invoker definitions and their attachments have one producer: the physical contract above.
 programme=programme.slice(0,functions[0].index)+chunks[1].replace('CREATE OR REPLACE FUNCTION','CREATE FUNCTION')+chunks[2]+programme.slice(tableGrants)
 for(const trigger of SUPPORT_GRANT_FINAL_PREAUTH_GUARDS.triggers.filter(trigger=>trigger.name!=='ue_support_grant_write_lock')){
  const sql=trigger.definition+';'
  if(programme.split(sql).length!==2)throw Error('Exact0115 physical trigger extraction differs: '+trigger.name)
  programme=programme.replace(sql,'')
 }
 if(/CREATE OR REPLACE FUNCTION/.test(programme))throw Error('Fresh current support producer must be additive')
 const prerequisites=SUPPORT_GRANT_OLD_FUNCTIONS.filter(fn=>!['ue_support_grant_write_lock','ue_support_diagnostic_snapshot'].includes(fn.name))
 return supportGrantProfileCheck(prerequisites,'fresh_shared_helpers')+'\n'+programme+'\n'+supportGrantProfileCheck(SUPPORT_GRANT_FINAL_FUNCTIONS,'fresh_final_profiles')
}
