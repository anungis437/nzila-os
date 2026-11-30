/** Test fixture derivation from the actual current canonical compiler; never admit a policy merely by its name. */
import {readFileSync} from 'node:fs'
import {compileSecurity} from '../../scripts/bootstrap-v2/security'
import type {V2Plan} from '../../scripts/bootstrap-v2/source'
import {sourcePolicySubsetAssertor} from './source-policy-subset-testkit'
export const HS_EXISTING_SOURCE_POLICIES_QUERY=`SELECT c.relname AS table,p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,
 ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(r)::text END FROM unnest(p.polroles) r) AS roles,
 pg_get_expr(p.polqual,p.polrelid) AS using,pg_get_expr(p.polwithcheck,p.polrelid) AS check,
 ARRAY(SELECT DISTINCT pn.nspname||'.'||fn.proname FROM pg_depend d JOIN pg_proc fn ON fn.oid=d.refobjid JOIN pg_namespace pn ON pn.oid=fn.pronamespace WHERE d.classid='pg_policy'::regclass AND d.objid=p.oid AND d.refclassid='pg_proc'::regclass ORDER BY 1) AS functions
 FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid WHERE c.relname IN('workplace_incidents','ue_health_safety_incident_bindings') ORDER BY c.relname,p.polname`
export function currentCanonicalIncidentTableSql(){
 const plan=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
 return plan.statements.filter(statement=>/^CREATE TABLE "(?:workplace_incidents|ue_health_safety_incident_bindings)" /.test(statement.sql)).map(statement=>statement.sql)
}
export function currentCanonicalHealthSafetyPolicySql(){
 const plan=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
 return compileSecurity(plan).statements.filter(sql=>/^CREATE POLICY .* ON public\."(?:workplace_incidents|ue_health_safety_incident_bindings)" /s.test(sql))
}
/** Match the complete current source contract, including exact custom-function dependencies. */
export const assertCurrentCanonicalHealthSafetyPolicies = sourcePolicySubsetAssertor(
 ['public.workplace_incidents','public.ue_health_safety_incident_bindings'],
 currentCanonicalHealthSafetyPolicySql,
 true,
)
