/** Shared actual product fixture: canonical auth/current case facts, forced RLS, real mandatory audit; no native claim. */
import {drizzle} from 'drizzle-orm/pglite'
import type {PGlite} from '@electric-sql/pglite'
import type {RLSTx} from '../../lib/db/with-rls-context'
import {healthSafetyIncidentFixture} from './health-safety-incident-testkit'
export async function healthSafetyProductFixture(){
 const f=await healthSafetyIncidentFixture()
 try{
  for(const table of ['ue_authority_mandates','ue_authority_delegations','ue_authority_acceptances','ue_authority_issuance_rules','ue_authority_workaid_matters','case_authority_scopes','case_respondents','bargaining_units','case_territories'])await f.db.exec(`GRANT SELECT ON public.${table} TO union_eyes_runtime;
   CREATE POLICY hs_component_facts ON public.${table} FOR SELECT TO union_eyes_runtime USING(user_management.auth_business_org_authorized(organization_id,NULL::text[]))`)
  await f.db.exec('ALTER TABLE claims ADD COLUMN claim_number varchar(50);ALTER TABLE grievances ADD COLUMN grievance_number varchar(50)')
  await f.db.query("UPDATE claims SET claim_number='SAFE-CASE-REFERENCE' WHERE claim_id=$1",[f.caseId])
  const db=drizzle(f.db as unknown as PGlite)
  const tx=new Proxy(db,{get(target,key){
   if(key==='execute')return async(statement:Parameters<typeof db.execute>[0])=>(await target.execute(statement)).rows
   const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value
  }}) as unknown as RLSTx
  const run=<T>(actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<T>)=>{
   if(actor.organizationId!==f.org)throw new Error('No foreign component session was declared')
   return f.tenant(actor.userId,()=>work(tx))
  }
  return {...f,run}
 }catch(error){await f.db.close();throw error}
}
