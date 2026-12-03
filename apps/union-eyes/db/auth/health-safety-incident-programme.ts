/** Exact reviewed migration source is the additive post-auth producer. Platform0111 only declares storage. */
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {compileHealthSafetyIncidentAuthoritySql,HS_FUNCTIONS} from './health-safety-incident-authority'
export const HS_DECLARATION_SQL_SHA256='f2061b396f823c4bf60024faa23ac1fc8041326886b6ce2fa4b448af9310ba92'
export const HS_SCOPED_SQL_SHA256='a3a304ae6165e18c25c8635f7afe537878158dd2eb35c208f202bf3a1c629a21'
export const HS_MIGRATION_REFERENCES=[
 {path:'apps/union-eyes/db/migrations-platform/0111_health_safety_case_boundary.sql',sha256:HS_DECLARATION_SQL_SHA256,phase:'declaration'},
 {path:'apps/union-eyes/db/migrations-cache/0081_health_safety_case_boundary_rls.sql',sha256:HS_SCOPED_SQL_SHA256,phase:'post-auth-after-platform117'},
] as const
export function healthSafetyProgrammeFromMigrationSources(declaration:string,scoped:string){
 const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
 if(digest(declaration)!==HS_DECLARATION_SQL_SHA256||digest(scoped)!==HS_SCOPED_SQL_SHA256)throw Error('Exact reviewed H&S migration source bytes differ')
 if(/CREATE(?: OR REPLACE)? FUNCTION/.test(declaration))throw Error('Platform0111 is declaration-only; dependent authority follows platform117')
 const begin='-- BEGIN HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM',end='-- END HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM'
 if(scoped.split(begin).length!==2||scoped.split(end).length!==2)throw Error('Exact unique H&S post-auth migration boundary required')
 const programme=scoped.slice(scoped.indexOf(begin)+begin.length,scoped.indexOf(end)).trim()
 if(programme!==compileHealthSafetyIncidentAuthoritySql().trim())throw Error('Exact current H&S source and immutable post-auth migration programme differ')
 const names=[...programme.matchAll(/CREATE FUNCTION public\.([a-z_]+)\(/g)].map(match=>match[1])
 if(JSON.stringify(names)!==JSON.stringify(HS_FUNCTIONS.map(fn=>fn.name))||/CREATE OR REPLACE FUNCTION/.test(programme))throw Error('Exact additive H&S function producer order required')
 return programme
}
export function compileHealthSafetyIncidentPostAuthSql(){
 return healthSafetyProgrammeFromMigrationSources(
  readFileSync(new URL('../migrations-platform/0111_health_safety_case_boundary.sql',import.meta.url),'utf8'),
  readFileSync(new URL('../migrations-cache/0081_health_safety_case_boundary_rls.sql',import.meta.url),'utf8'))
}
