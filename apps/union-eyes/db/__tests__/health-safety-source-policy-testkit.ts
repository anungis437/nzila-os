/** Test fixture derivation from the actual current canonical compiler; never admit a policy merely by its name. */
import {readFileSync} from 'node:fs'
import {compileSecurity} from '../../scripts/bootstrap-v2/security'
import type {V2Plan} from '../../scripts/bootstrap-v2/source'
import type {HealthSafetyPolicyContract} from '../auth/health-safety-incident-authority'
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
const EXPECTED_SOURCE_SQL_SHA256='fce5b0cfeca893a92312dbca9a5d04567d7b6a1ca73a05b9fdd7f1624d4f7651'
const EXPECTED_SOURCE_POLICIES:HealthSafetyPolicyContract[]=[
  {
    "table": "workplace_incidents",
    "name": "ue_v2_delete",
    "command": "d",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "(( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AS auth_business_org_authorized) AND ((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)))",
    "check": null,
    "functions": [
      "user_management.auth_business_org_authorized"
    ]
  },
  {
    "table": "workplace_incidents",
    "name": "ue_v2_insert",
    "command": "a",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": null,
    "check": "(( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AS auth_business_org_authorized) AND ((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)))",
    "functions": [
      "user_management.auth_business_org_authorized"
    ]
  },
  {
    "table": "workplace_incidents",
    "name": "ue_v2_select",
    "command": "r",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "(( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AS auth_business_org_authorized) AND ((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)))",
    "check": null,
    "functions": [
      "user_management.auth_business_org_authorized"
    ]
  },
  {
    "table": "workplace_incidents",
    "name": "ue_v2_update",
    "command": "w",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "(( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AS auth_business_org_authorized) AND ((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)))",
    "check": "(( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AS auth_business_org_authorized) AND ((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)))",
    "functions": [
      "user_management.auth_business_org_authorized"
    ]
  },
  {
    "table": "workplace_incidents",
    "name": "ue_v2_verified_business_session",
    "command": "*",
    "permissive": false,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid, NULL::text[]) AS auth_business_org_authorized)",
    "check": "( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid, NULL::text[]) AS auth_business_org_authorized)",
    "functions": [
      "user_management.auth_business_org_authorized"
    ]
  }
]
export async function assertCurrentCanonicalHealthSafetyPolicies(rows:HealthSafetyPolicyContract[]){
 const {createHash}=await import('node:crypto')
 if(createHash('sha256').update(currentCanonicalHealthSafetyPolicySql().join('\n')).digest('hex')!==EXPECTED_SOURCE_SQL_SHA256)throw new Error('Current canonical H&S source policy compiler changed')
 const order=(values:HealthSafetyPolicyContract[])=>[...values].sort((a,b)=>(a.table+':'+a.name).localeCompare(b.table+':'+b.name))
 if(JSON.stringify(order(rows))!==JSON.stringify(order(EXPECTED_SOURCE_POLICIES)))throw new Error('Complete canonical H&S source policy body/roles/command/geometry differs')
 return rows
}
