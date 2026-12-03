/** Canonical-auth/RLS component fixture. Synthetic pre-existing instruments; no native/institutional acceptance. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { caseDomainFixture } from './case-primary-domain-testkit'
import {compileExternalReadRolePreparationSql,compileExternalReadRoleFinalizationSql} from '../../lib/external-resource-read/source'
import { compileHealthSafetyIncidentAuthoritySql,healthSafetyIncidentObjectViolations,HS_AUTHORITY_CATALOG_QUERY } from '../auth/health-safety-incident-authority'
import {INSTALLER_OWNER_CONTEXT_QUERY,type InstallerOwnerContext} from '../auth/installer-owner-context'
import {AUDIT_AUTHOR_GUARDS} from '../auth/audit-author-guards'
import {applyPhysicalGuards,inspectPhysicalGuards,planPhysicalGuards} from '../auth/physical-guard-catalog'
import {currentCanonicalIncidentTableSql,currentCanonicalHealthSafetyPolicySql,HS_EXISTING_SOURCE_POLICIES_QUERY,assertCurrentCanonicalHealthSafetyPolicies} from './health-safety-source-policy-testkit'
import {immutableHealthSafetyCoreReference} from '../auth/health-safety-workflow-programme'
import {currentFunctionViolations} from '../../lib/operations/catalog-admission-core.mjs'
export async function healthSafetyIncidentFixture(options:{databaseOwner?:'ue_v2_owner';corePhase?:'immutable-forward-preimage';beforeAuthorityInstall?:(fixture:Awaited<ReturnType<typeof caseDomainFixture>>)=>Promise<void>}={}){

 const f=await caseDomainFixture(false)
 try{
 await f.db.exec(`CREATE TABLE public.organizations(id uuid PRIMARY KEY);
  ALTER TABLE public.organizations OWNER TO ue_v2_owner;
  ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.organizations FORCE ROW LEVEL SECURITY;
  GRANT SELECT(id) ON public.organizations TO union_eyes_runtime;
  CREATE POLICY fixture_selected_org ON public.organizations TO union_eyes_runtime
   USING(id::text=NULLIF(current_setting('app.current_org_id',true),''));`)
 await f.db.query('INSERT INTO public.organizations VALUES($1)',[f.org])
 const currentTable=currentCanonicalIncidentTableSql().filter(sql=>sql.startsWith('CREATE TABLE \"workplace_incidents\" '))
 if(currentTable.length!==1)throw new Error('Exact actual canonical incident CREATE TABLE source required')
 await f.db.exec(currentTable[0])
 const sourcePlan=JSON.parse(readFileSync(resolve(__dirname,'../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),'utf8')) as {statements:Array<{sql:string}>}
 for(const statement of sourcePlan.statements.filter(statement=>/^CREATE (?:UNIQUE )?INDEX .* ON \"workplace_incidents\" /.test(statement.sql)))await f.db.exec(statement.sql)
 const historical=randomUUID()
 await f.db.query(`INSERT INTO public.workplace_incidents(id,organization_id,incident_number,claim_id,incident_type,severity,incident_date,reported_date,location_description,description,created_by,status,created_at,updated_at)
  VALUES($1,$2,$3,$4,'injury','minor',now(),now(),'PRIVATE-HISTORICAL-LOCATION','PRIVATE-HISTORICAL-MEDICAL-NARRATIVE',$5,'reported',now(),now())`,[historical,f.org,`INC-${new Date().getUTCFullYear()}-0099`,f.caseId,f.actor])
 const migration=readFileSync(resolve(__dirname,'../migrations-platform/0111_health_safety_case_boundary.sql'),'utf8')
 await f.db.exec(migration)
 if(options.beforeAuthorityInstall)await options.beforeAuthorityInstall(f)
 await f.db.exec(`ALTER TABLE public.workplace_incidents OWNER TO ue_v2_owner;ALTER TABLE public.workplace_incidents ENABLE ROW LEVEL SECURITY;ALTER TABLE public.workplace_incidents FORCE ROW LEVEL SECURITY;
  GRANT SELECT,INSERT,UPDATE,DELETE ON public.workplace_incidents TO union_eyes_runtime;
  ALTER TABLE public.ue_health_safety_incident_bindings ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.ue_health_safety_incident_bindings FORCE ROW LEVEL SECURITY;
  GRANT SELECT,INSERT ON public.ue_health_safety_incident_bindings TO union_eyes_runtime;
  `)
 for(const statement of currentCanonicalHealthSafetyPolicySql())await f.db.exec(statement)
 const sourcePolicies=(await f.db.query(HS_EXISTING_SOURCE_POLICIES_QUERY)).rows
 const additionalSourcePolicies=await assertCurrentCanonicalHealthSafetyPolicies(sourcePolicies as never)
 await f.db.exec(compileExternalReadRolePreparationSql())
 await f.db.exec(compileExternalReadRoleFinalizationSql())
 const execute=async(sql:string)=>(await f.db.query(sql)).rows
 await f.db.exec('BEGIN;SET LOCAL ROLE ue_v2_owner')
 try{const guards=planPhysicalGuards(AUDIT_AUTHOR_GUARDS,await inspectPhysicalGuards(AUDIT_AUTHOR_GUARDS,execute));await applyPhysicalGuards(AUDIT_AUTHOR_GUARDS,execute,guards.fingerprint);await f.db.exec('COMMIT')}catch(error){await f.db.exec('ROLLBACK');throw error}
 await f.db.exec('REVOKE CREATE ON SCHEMA public FROM ue_v2_owner')
 if(options.databaseOwner){const name=String((await f.db.query('SELECT current_database() AS name')).rows[0].name);await f.db.exec('ALTER DATABASE "'+name.replaceAll('"','""')+'" OWNER TO ue_v2_owner')}
 const ownerTopology=(await f.db.query<{topology:InstallerOwnerContext}>(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology
 // Immutable0081 remains a strict old reference. This component installs the
 // effective current source directly; native forward proof separately executes0081→0084.
 const immutable=await immutableHealthSafetyCoreReference()
 const authorityProgramme=options.corePhase?immutable.programme:compileHealthSafetyIncidentAuthoritySql()
 const effectiveAuthorityProgrammes=Object.freeze([authorityProgramme,f.canonicalAuditHeadProgramme])
 await f.db.exec('BEGIN')
 try{await f.db.exec(authorityProgramme);await f.db.exec('COMMIT')}catch(error){await f.db.exec('ROLLBACK');throw error}
 const observed=(await f.db.query(HS_AUTHORITY_CATALOG_QUERY)).rows
 const failures=options.corePhase?currentFunctionViolations(immutable.profiles,observed):await healthSafetyIncidentObjectViolations(observed,ownerTopology,effectiveAuthorityProgrammes)
 if(failures.length)throw Error('Whole H&S constructor object contract refused: '+failures.join('; '))
 await f.db.query("UPDATE user_management.organization_users SET role='health_safety_rep' WHERE user_id=$1 AND organization_id=$2",[f.actor,f.org])

 return {...f,historical,additionalSourcePolicies,ownerTopology,effectiveAuthorityProgrammes}
 }catch(error){await f.db.close();throw error}
}
