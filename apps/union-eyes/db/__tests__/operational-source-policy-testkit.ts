/** Test fixture derivation from the actual current canonical compiler; never admit a policy merely by its name. */
import {readFileSync} from 'node:fs'
import {compileSecurity} from '../../scripts/bootstrap-v2/security'
import type {V2Plan} from '../../scripts/bootstrap-v2/source'
import type {OperationalPolicyContract} from '../auth/operational-controls-authority'
export const OPERATIONAL_EXISTING_ALERT_POLICIES_QUERY=`SELECT c.relname AS table,p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,
 ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(r)::text END FROM unnest(p.polroles) r) AS roles,
 pg_get_expr(p.polqual,p.polrelid) AS using,pg_get_expr(p.polwithcheck,p.polrelid) AS check
 FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid WHERE c.relname IN('alert_rules','alert_executions') ORDER BY c.relname,p.polname`
export function currentCanonicalAlertTableSql(){
 const plan=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
 return plan.statements.filter(statement=>/^CREATE TABLE "(?:alert_rules|alert_executions)" /.test(statement.sql)).map(statement=>statement.sql)
}
export function currentCanonicalAlertPolicySql(){
 const plan=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
 return compileSecurity(plan).statements.filter(sql=>/^CREATE POLICY .* ON public\."(?:alert_rules|alert_executions)" /s.test(sql))
}
const EXPECTED_SOURCE_SQL_SHA256='c50908dd812162f566c3566783824997302a9edee5435aaaf1200e148c3d73ee'
const EXPECTED_SOURCE_POLICIES:OperationalPolicyContract[]=[
  {
    "table": "alert_executions",
    "name": "ue_v2_select",
    "command": "r",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "(( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AS auth_business_org_authorized) AND (EXISTS ( SELECT 1\n   FROM alert_rules v2_parent\n  WHERE (v2_parent.id = alert_executions.alert_rule_id))))",
    "check": null
  },
  {
    "table": "alert_executions",
    "name": "ue_v2_system_insert",
    "command": "a",
    "permissive": true,
    "roles": [
      "union_eyes_system"
    ],
    "using": null,
    "check": "true"
  },
  {
    "table": "alert_executions",
    "name": "ue_v2_verified_business_session",
    "command": "*",
    "permissive": false,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid, NULL::text[]) AS auth_business_org_authorized)",
    "check": "( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid, NULL::text[]) AS auth_business_org_authorized)"
  },
  {
    "table": "alert_rules",
    "name": "ue_v2_select",
    "command": "r",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "(( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AS auth_business_org_authorized) AND ((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)))",
    "check": null
  },
  {
    "table": "alert_rules",
    "name": "ue_v2_system_insert",
    "command": "a",
    "permissive": true,
    "roles": [
      "union_eyes_system"
    ],
    "using": null,
    "check": "true"
  },
  {
    "table": "alert_rules",
    "name": "ue_v2_system_select",
    "command": "r",
    "permissive": true,
    "roles": [
      "union_eyes_system"
    ],
    "using": "true",
    "check": null
  },
  {
    "table": "alert_rules",
    "name": "ue_v2_verified_business_session",
    "command": "*",
    "permissive": false,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid, NULL::text[]) AS auth_business_org_authorized)",
    "check": "( SELECT user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid, NULL::text[]) AS auth_business_org_authorized)"
  }
]
export async function assertCurrentCanonicalAlertPolicies(rows:OperationalPolicyContract[]){
 const {createHash}=await import('node:crypto')
 if(createHash('sha256').update(currentCanonicalAlertPolicySql().join('\n')).digest('hex')!==EXPECTED_SOURCE_SQL_SHA256)throw new Error('Current canonical alert policy compiler source changed')
 const order=(values:OperationalPolicyContract[])=>[...values].sort((a,b)=>(a.table+':'+a.name).localeCompare(b.table+':'+b.name))
 if(JSON.stringify(order(rows))!==JSON.stringify(order(EXPECTED_SOURCE_POLICIES)))throw new Error('Complete canonical alert policy body/roles/command/geometry differs from source-only deparse')
 return rows
}
