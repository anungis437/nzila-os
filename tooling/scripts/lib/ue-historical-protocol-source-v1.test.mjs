import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { compileHistoricalProtocolSource, assertHistoricalProtocolSource, planHistoricalProtocolPrivileges } from './ue-historical-protocol-source-v1.mjs'
import { assessHistoricalProtocolAdmission } from './ue-historical-protocol-admission-v1.mjs'
const W = process.env.UE_HISTORICAL_SOURCE_REPO
assert.ok(W, 'Explicit source checkout required; these are component controls, never a DB pass')
const profile = await compileHistoricalProtocolSource(W)
const roles = ['union_eyes_runtime','union_eyes_system']
function synthetic() {
  const entries = profile.contract.payload.entries.filter(row => profile.deniedTables.includes(row.table) || ['member_history_events','report_field_grants'].includes(row.table))
  const policies = entries.flatMap(row => row.runtime.map(privilege => ({ table_name:row.table,polname:'unit_'+privilege,polcmd:({SELECT:'r',INSERT:'a',UPDATE:'w',DELETE:'d'})[privilege],polpermissive:true,roles:['union_eyes_runtime'],public_role:false,qual:'organization_id = unit_context()',with_check:'organization_id = unit_context()' })))
  return { roles:roles.map(rolname => ({rolname,rolsuper:false,rolbypassrls:false,rolcreatedb:false,rolcreaterole:false})),
    membership:[], schemaUsage:roles.flatMap((rolname,index) => (index ? profile.contract.payload.systemSchemaUsage : profile.contract.payload.runtimeSchemaUsage).map(nspname => ({rolname,nspname}))),schemaCreate:[],
    relations:entries.map(row => ({schema_name:'public',table_name:row.table,relkind:'r',relrowsecurity:true,relforcerowsecurity:true,runtime:[...row.runtime],system:[...row.system]})),policies,
    publicGrants:[],sequences:[],definers:[],defaults:[],dedicatedRoles:[],
    columnGrants:profile.approvedReleasedColumnGrant.columns.map(column_name => ({schema_name:'public',table_name:'report_field_grants',column_name,role_name:'union_eyes_runtime',privilege_type:'UPDATE',is_grantable:false})),
    historicalReleasedRoleSeed:structuredClone(profile.releasedRoleSeed),
    historicalSourceRoles:roles.map(rolname => ({rolname,rolsuper:false,rolcanlogin:false,rolbypassrls:false,rolinherit:true,rolcreatedb:false,rolcreaterole:false,rolreplication:false})),historicalSourceRoleEdges:[],historicalCanonicalObjects:[],
    historicalBoundaryColumns:profile.deniedTables.map(table_name => ({table_name,column_name:'organization_id',type:'uuid',not_null:true,owner:'qa_operator'})) }
}
function denied(change) { const input=synthetic();change(input); const report=assessHistoricalProtocolAdmission(profile,input);assert.equal(report.ok,false);assert.ok(report.violations.length) }
test('immutable953 plus exact released effects yields deterministic source delta, never target authority', () => {
  assert.equal(profile.targetObservationsUsed,false);assert.equal(profile.contract.digest,'e8bd0390de28c610c5104dc87dac482c23467b45612c22737f0985418413ad43')
  assert.equal(profile.sourcePrefix[0].through,'0103_member_history_integrity');assert.equal(profile.sourcePrefix[1].through,'0077_member_history_integrity_rls_closure')
  assert.equal(profile.sourceDelta.length,5);assert.equal(profile.extrasClosed.length,13);assert.equal(profile.cohort.originalCases,54)
  assert.deepEqual(profile.contract.payload.entries.find(row => row.table==='member_history_events').runtime,['SELECT','INSERT'])
  assert.deepEqual(profile.approvedReleasedColumnGrant.columns,['revoked_at','revoked_by'])
})
test('source profile is immutable and cannot be supplied as caller JSON', () => {
  assert.throws(() => assertHistoricalProtocolSource(structuredClone(profile)));assert.throws(() => profile.contract.payload.entries[0].runtime.push('DELETE'))
})
test('component authority fixture never promotes source authority to54/current/staging acceptance', () => {
  const report=assessHistoricalProtocolAdmission(profile,synthetic());assert.deepEqual(report.violations,[])
  assert.equal(report.ok,true);assert.equal(report.historicalProtocolContextQualified,false);assert.equal(report.originalCohortQualification,'NOT_EXECUTED')
  assert.equal(report.applicationReady,false);for(const result of Object.values(report.outOfContext))assert.equal(result,'NOT_PROVEN')
})
test('deny boundary rejects table privileges', () => denied(input => input.relations[0].runtime=['SELECT']))
test('deny boundary rejects an additional policy even when no table grant exists', () => denied(input => input.policies.push({table_name:profile.deniedTables[0],polname:'widen',polcmd:'r',polpermissive:true,roles:['union_eyes_runtime'],qual:'false',with_check:null})))
test('deny boundary rejects missing FORCE RLS', () => denied(input => input.relations[0].relforcerowsecurity=false))
test('deny boundary rejects runtime ownership', () => denied(input => input.historicalBoundaryColumns[0].owner='union_eyes_runtime'))
test('deny boundary rejects changed organization type/nullability', () => denied(input => input.historicalBoundaryColumns[0].not_null=false))
test('deny boundary rejects column privileges', () => denied(input => input.columnGrants.push({schema_name:'public',table_name:profile.deniedTables[0],column_name:'organization_id',role_name:'union_eyes_runtime',privilege_type:'SELECT',is_grantable:false})))
test('history released narrow rights reject UPDATE reintroduction', () => denied(input => input.relations.find(row=>row.table_name==='member_history_events').runtime.push('UPDATE')))
test('released two-column ACL rejects missing column', () => denied(input => input.columnGrants.pop()))
test('released two-column ACL rejects additional column', () => denied(input => input.columnGrants.push({...input.columnGrants[0],column_name:'approved_by'})))
test('released two-column ACL rejects grant option', () => denied(input => input.columnGrants[0].is_grantable=true))
test('unknown tables remain unclassified even with empty rights', () => denied(input => input.relations.push({schema_name:'public',table_name:'unknown_future_authority',relkind:'r',runtime:[],system:[]})))
test('published later component is refused even closed', () => denied(input => input.relations.push({schema_name:'public',table_name:profile.extrasClosed[0],relkind:'r',runtime:[],system:[]})))
test('role login escalation is refused', () => denied(input => input.historicalSourceRoles[0].rolcanlogin=true))
test('role graph edges in either direction are refused', () => denied(input => input.historicalSourceRoleEdges.push({member:'other',parent:'union_eyes_runtime'})))
test('current compiler companions or canonical receipt cannot enter the prefix context', () => denied(input => input.historicalCanonicalObjects.push({schema:'public',name:'ue_v2_bootstrap_receipt'})))
test('callable SECURITY DEFINER is refused without current-function allowance', () => denied(input => input.definers.push({nspname:'public',proname:'elevate',runtime_execute:true})))
test('source effect tables cannot disappear', () => denied(input => input.relations=input.relations.filter(row=>row.table_name!=='member_history_events')))
test('tampered source refuses before any SQL driver or target can be used', async () => {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ue-source-only-negative-'))
  try { const file=path.join(temp,'apps/union-eyes/lib/operations/catalog-authority-contract.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'{}');await assert.rejects(compileHistoricalProtocolSource(temp),/published source bytes differ/) }
  finally { fs.rmSync(temp,{recursive:true,force:true}) }
})

test('shipped exact planner emits the released overlay without granting unknown or deny-boundary tables', async () => {
  const { statements, executed } = await planHistoricalProtocolPrivileges(profile,[...profile.deniedTables,'member_history_events','report_field_grants','unknown_future_authority'],W)
  assert.equal(executed,false)
  assert.ok(statements.some(sql => sql === 'GRANT SELECT,INSERT ON TABLE public.\"member_history_events\" TO union_eyes_runtime'))
  assert.ok(statements.some(sql => sql.startsWith('REVOKE ALL ON ALL TABLES')))
  for(const table of [...profile.deniedTables,'unknown_future_authority']) assert.equal(statements.some(sql => sql.startsWith('GRANT ') && sql.includes('\"'+table+'\"')),false)
})

test('released11role seed is independently parsed and changes refuse', () => {assert.equal(profile.releasedRoleSeed.length,11);denied(input=>input.historicalReleasedRoleSeed[0].role_level=999)})


/** The reset state is the actual native failure observed in the preserved v4
 * source compiler. These component controls prove the emitted source repair
 * and unchanged oracle; native ACL materialization still needs its own proof. */
const { parseSql } = await import(new URL('file://' + W + '/apps/union-eyes/scripts/lib/sql-census/parse.ts'))
const presentProtocolTables = [...profile.deniedTables, 'member_history_events', 'report_field_grants']
async function releasedColumnStatement() {
  const { statements } = await planHistoricalProtocolPrivileges(profile, presentProtocolTables, W)
  const parsed = await parseSql(statements.at(-1))
  assert.equal(parsed.ok, true)
  assert.equal(parsed.statements.length, 1)
  const grant = parsed.statements[0].GrantStmt
  assert.ok(grant?.is_grant)
  return { statements, grant }
}
test('released column GRANT follows all reset and table GRANT statements', async () => {
  const { statements, grant } = await releasedColumnStatement()
  assert.ok(statements[0].startsWith('REVOKE ALL ON ALL TABLES'))
  assert.ok(statements.slice(0,-1).some(sql => sql === 'GRANT SELECT,INSERT,UPDATE ON TABLE public."report_field_grants" TO union_eyes_runtime'))
  assert.equal(grant.objtype, 'OBJECT_TABLE')
  assert.deepEqual(grant.objects.map(row => [row.RangeVar.schemaname,row.RangeVar.relname]), [['public','report_field_grants']])
  assert.deepEqual(grant.grantees.map(row => row.RoleSpec.rolename), ['union_eyes_runtime'])
  assert.equal(grant.privileges.length, 1)
  assert.equal(grant.privileges[0].AccessPriv.priv_name, 'update')
  assert.deepEqual(grant.privileges[0].AccessPriv.cols.map(row => row.String.sval), ['revoked_at','revoked_by'])
  assert.equal(Boolean(grant.grant_option), false)
})
test('unchanged source oracle refuses observed post-reset loss and accepts exact parsed source repair', async () => {
  const input = synthetic()
  input.columnGrants = []
  const reset = assessHistoricalProtocolAdmission(profile,input)
  assert.equal(reset.ok,false)
  assert.ok(reset.violations.some(value => value.includes('UPDATE columns are [], expected [revoked_at,revoked_by]')))
  const { grant } = await releasedColumnStatement()
  input.columnGrants = grant.privileges[0].AccessPriv.cols.map(row => ({schema_name:grant.objects[0].RangeVar.schemaname,
    table_name:grant.objects[0].RangeVar.relname,column_name:row.String.sval,role_name:grant.grantees[0].RoleSpec.rolename,
    privilege_type:grant.privileges[0].AccessPriv.priv_name.toUpperCase(),is_grantable:Boolean(grant.grant_option)}))
  assert.deepEqual(assessHistoricalProtocolAdmission(profile,input).violations,[])
})
test('restored source grant cannot admit widened columns after reset', async () => {
  const input=synthetic();input.columnGrants=[]
  const {grant}=await releasedColumnStatement()
  input.columnGrants=grant.privileges[0].AccessPriv.cols.map(row=>({schema_name:'public',table_name:'report_field_grants',column_name:row.String.sval,
    role_name:'union_eyes_runtime',privilege_type:'UPDATE',is_grantable:false}))
  input.columnGrants.push({...input.columnGrants[0],column_name:'approved_by'})
  assert.equal(assessHistoricalProtocolAdmission(profile,input).ok,false)
})
test('source column planner never grants against an absent relation or borrows other approved grants', async () => {
  const {statements}=await planHistoricalProtocolPrivileges(profile,['member_history_events','auth_user','unknown_future_authority'],W)
  const columnStatements=[]
  for(const sql of statements){const parsed=await parseSql(sql);assert.equal(parsed.ok,true);for(const node of parsed.statements)if(node.GrantStmt?.is_grant&&node.GrantStmt.privileges?.some(row=>row.AccessPriv.cols))columnStatements.push(node.GrantStmt)}
  assert.deepEqual(columnStatements,[])
})
