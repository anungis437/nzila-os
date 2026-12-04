import { expect, it } from 'vitest'
import { parseSql } from '../../scripts/lib/sql-census/parse'
import {
  CANONICAL_AUDIT_HEAD_ARGUMENTS, CANONICAL_AUDIT_HEAD_BODY,
  CANONICAL_AUDIT_HEAD_CATALOG_QUERY, CANONICAL_AUDIT_HEAD_OWNER,
  canonicalAuditHeadViolations, compileCanonicalAuditHeadSql,
  CANONICAL_AUDIT_CHAIN_GUARD_BODY, CANONICAL_AUDIT_CHAIN_GUARD_TRIGGER,
  CANONICAL_AUDIT_FAMILY_CATALOG_QUERY, compileCanonicalAuditFamilySql,
  canonicalAuditChainGuardViolations, canonicalAuditChainTriggerViolations, canonicalAuditFamilyViolations,
} from '../auth/canonical-audit-head-authority'
import { projectSourcePhysicalTriggers } from '../../scripts/bootstrap-v2/physical-trigger-source'
import { SECURITY_COMPANIONS } from '../auth/security-companions'

const valid = (): Record<string, unknown> => ({
  name: 'ue_canonical_audit_chain_head', body: CANONICAL_AUDIT_HEAD_BODY,
  args: CANONICAL_AUDIT_HEAD_ARGUMENTS, returns: 'text', owner: CANONICAL_AUDIT_HEAD_OWNER,
  prosecdef: true, provolatile: 'v', proleakproof: false, proretset: false,
  proisstrict: false, proparallel: 'u', prokind: 'f', procost: 100, prorows: 0,
  provariadic: '0', prosupport: '-', pronargdefaults: 0, defaults: null,
  proargnames: ['row_org'], proargmodes: null, language: 'plpgsql',
  proconfig: ['search_path=pg_catalog'], owner_closed: true,
  reader_public_usage: true, reader_public_create: false,
  reader_public_grant_option: false, no_grant_options: true,
  callers: [CANONICAL_AUDIT_HEAD_OWNER, 'ue_v2_owner', 'union_eyes_runtime', 'union_eyes_system'].sort(),
})


const validGuard = (): Record<string, unknown> => ({...valid(),
  name: 'ue_audit_guard_chain_predecessor', body: CANONICAL_AUDIT_CHAIN_GUARD_BODY,
  args: '', returns: 'trigger', proargnames: null,
  callers: [CANONICAL_AUDIT_HEAD_OWNER, 'ue_v2_owner'].sort(),
})
const validTrigger = (): Record<string, unknown> => ({
  schema: 'public', table_name: 'audit_logs', table_owner: 'ue_v2_owner', name: CANONICAL_AUDIT_CHAIN_GUARD_TRIGGER,
  function_schema: 'public', function_name: 'ue_audit_guard_chain_predecessor', tgtype: 7,
  tgenabled: 'O', tgdeferrable: false, tginitdeferred: false, is_constraint: false,
  has_condition: false, columns: '', args_hex: '', old_table: null, new_table: null, tgisinternal: false,
})
const validFamily = () => [valid(), validGuard(), validTrigger()].map((source_row, source_facet) => ({source_facet, source_row}))

it('parses one hash-only definer with one UUID argument and exactly four granted audit columns', async () => {
  const parsed = await parseSql(compileCanonicalAuditHeadSql())
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) throw Error(parsed.message)
  const definitions = parsed.statements.flatMap(node => node.CreateFunctionStmt ? [node.CreateFunctionStmt] : [])
  expect(definitions).toHaveLength(1)
  const fn = definitions[0]
  expect(fn.funcname.map((part: {String: {sval: string}}) => part.String.sval)).toEqual(['public', 'ue_canonical_audit_chain_head'])
  expect(fn.parameters).toHaveLength(1)
  expect(fn.parameters[0].FunctionParameter.name).toBe('row_org')
  expect(fn.parameters[0].FunctionParameter.argType.names.at(-1).String.sval).toBe('uuid')
  expect(fn.returnType.names.at(-1).String.sval).toBe('text')
  const options = new Map(fn.options.map((option: {DefElem: {defname: string; arg: unknown}}) => [option.DefElem.defname, option.DefElem.arg]))
  expect(options.get('security')).toEqual({Boolean: {boolval: true}})
  expect(options.get('language')).toEqual({String: {sval: 'plpgsql'}})
  expect(options.get('volatility')).toEqual({String: {sval: 'volatile'}})
  const grants = parsed.statements.flatMap(node => node.GrantStmt ? [node.GrantStmt] : [])
  const tableGrants = grants.filter(grant => grant.objtype === 'OBJECT_TABLE')
  expect(tableGrants).toHaveLength(1)
  expect(tableGrants[0].is_grant).toBe(true)
  expect(tableGrants[0].objects).toEqual([{RangeVar: {schemaname: 'public', relname: 'audit_logs', inh: true, relpersistence: 'p', location: expect.any(Number)}}])
  expect(tableGrants[0].privileges).toEqual([{AccessPriv: {priv_name: 'select', cols: [
    {String: {sval: 'id'}}, {String: {sval: 'organization_id'}},
    {String: {sval: 'created_at'}}, {String: {sval: 'content_hash'}},
  ]}}])
  expect(tableGrants[0].grantees.map((role: {RoleSpec: {rolename: string}}) => role.RoleSpec.rolename)).toEqual([CANONICAL_AUDIT_HEAD_OWNER])
  expect(tableGrants[0].grant_option === true).toBe(false)
  // No executable function is made public, no role or membership is created.
  const functionGrants = grants.filter(grant => grant.objtype === 'OBJECT_FUNCTION')
  const allowed = functionGrants.filter(grant => grant.is_grant)
  expect(allowed).toHaveLength(1)
  expect(allowed[0].grantees.map((role: {RoleSpec: {rolename: string}}) => role.RoleSpec.rolename).sort()).toEqual(['ue_v2_owner','union_eyes_runtime','union_eyes_system'])
  expect(functionGrants.some(grant => !grant.is_grant && grant.grantees.some((role: {RoleSpec: {roletype: string}}) => role.RoleSpec.roletype === 'ROLESPEC_PUBLIC'))).toBe(true)
  expect(parsed.statements.some(node => node.CreateRoleStmt || node.GrantRoleStmt)).toBe(false)
})

it('accepts the exact independently observed native function shape and rejects missing or overloaded definitions', () => {
  expect(canonicalAuditHeadViolations([valid()])).toEqual([])
  expect(canonicalAuditHeadViolations([])).not.toEqual([])
  expect(canonicalAuditHeadViolations([valid(), valid()])).not.toEqual([])
})

it('refuses changed body, scope namespace, owner and function or return identity', () => {
  for (const change of [
    {body: CANONICAL_AUDIT_HEAD_BODY + '\n-- changed'},
    {body: CANONICAL_AUDIT_HEAD_BODY.replaceAll('ue.audit_chain_head_partition','app.current_org_id')},
    {owner: 'union_eyes_runtime'}, {owner_closed: false},
    {name: 'other_schema.ue_canonical_audit_chain_head'}, {args: 'row_org text'}, {returns: 'jsonb'},
  ]) expect(canonicalAuditHeadViolations([{...valid(), ...change}])).not.toEqual([])
})

it('refuses public, extra or missing callers and inherited schema creation or grant authority', () => {
  for (const change of [
    {callers: [...valid().callers as string[], 'PUBLIC'].sort()},
    {callers: [...valid().callers as string[], 'other_reader'].sort()},
    {callers: ['union_eyes_runtime']}, {no_grant_options: false},
    {reader_public_create: true}, {reader_public_grant_option: true}, {reader_public_usage: false},
  ]) expect(canonicalAuditHeadViolations([{...valid(), ...change}])).not.toEqual([])
})

it('refuses changed execution headers, defaults, argument modes and search path', () => {
  for (const change of [
    {prosecdef: false}, {provolatile: 's'}, {proleakproof: true}, {proretset: true},
    {proisstrict: true}, {proparallel: 's'}, {prokind: 'p'}, {procost: 1}, {prorows: 1},
    {provariadic: '25'}, {prosupport: 'other'}, {pronargdefaults: 1}, {defaults: 'NULL::uuid'},
    {proargnames: ['other']}, {proargmodes: ['o']}, {language: 'sql'},
    {proconfig: ['search_path=public,pg_catalog']},
  ]) expect(canonicalAuditHeadViolations([{...valid(), ...change}])).not.toEqual([])
})

it('requires canonical table ownership and FORCE RLS, verified authorization and a nonreplicating closed reader', () => {
  const sql = compileCanonicalAuditHeadSql()
  expect(sql).toContain("c.relname='audit_logs'")
  expect(sql).toContain('c.relrowsecurity AND c.relforcerowsecurity')
  expect(sql).toContain("pg_get_userbyid(c.relowner)='ue_v2_owner'")
  expect(sql).toContain("to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL")
  expect(sql).toContain('rolcreaterole OR rolreplication')
  expect(CANONICAL_AUDIT_HEAD_CATALOG_QUERY).toContain('r.rolcreaterole OR r.rolreplication')
  expect(CANONICAL_AUDIT_HEAD_CATALOG_QUERY).toContain("n.nspname='public'")
})

it('registers the exact hash and predecessor-guard family once after all existing companions', () => {
  const selected = SECURITY_COMPANIONS.filter(companion => companion.id === 'canonical-audit-hash-head')
  expect(selected).toHaveLength(1)
  expect(SECURITY_COMPANIONS.at(-1)).toBe(selected[0])
  expect(selected[0].source).toBe('apps/union-eyes/db/auth/canonical-audit-head-authority.ts')
  expect(selected[0].requiredTables).toEqual(['audit_logs'])
  expect(selected[0].policyTables).toEqual(['public.audit_logs'])
  expect(selected[0].compile()).toBe(compileCanonicalAuditFamilySql())
  expect(selected[0].catalogQuery).toBe(CANONICAL_AUDIT_FAMILY_CATALOG_QUERY)
  expect(selected[0].inspect(validFamily())).toEqual([])
  const broadened = validFamily(); broadened[1].source_row.callers = ['PUBLIC']
  expect(selected[0].inspect(broadened)).not.toEqual([])
})

it('the source projector binds a single static BEFORE INSERT trigger and a closed trigger-only definer', async () => {
  const sql = compileCanonicalAuditFamilySql(), parsed = await parseSql(sql)
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) throw Error(parsed.message)
  expect(parsed.statements.filter(node => node.CreateFunctionStmt)).toHaveLength(2)
  expect(parsed.statements.filter(node => node.CreateTrigStmt)).toHaveLength(1)
  expect(await projectSourcePhysicalTriggers([], [sql], {'public.audit_logs':'ue_v2_owner'})).toEqual([{
    schema:'public', table_name:'audit_logs', table_owner:'ue_v2_owner', name:CANONICAL_AUDIT_CHAIN_GUARD_TRIGGER,
    function_schema:'public', function_name:'ue_audit_guard_chain_predecessor', tgtype:7,
    tgdeferrable:false, tginitdeferred:false, args_hex:'', exclusive:false, is_constraint:false,
    columns:[], old_table:null, new_table:null, condition:null,
  }])
  const guard = parsed.statements.flatMap(node => node.CreateFunctionStmt ? [node.CreateFunctionStmt] : [])
    .find(fn => fn.funcname.at(-1).String.sval === 'ue_audit_guard_chain_predecessor')!
  expect(guard.parameters ?? []).toEqual([])
  expect(guard.returnType.names.at(-1).String.sval).toBe('trigger')
  const grants = parsed.statements.flatMap(node => node.GrantStmt ? [node.GrantStmt] : [])
  const callable = grants.filter(grant => grant.is_grant && grant.objtype === 'OBJECT_FUNCTION' &&
    grant.objects.some((node: {ObjectWithArgs?: {objname: {String:{sval:string}}[]}}) => node.ObjectWithArgs?.objname.at(-1)?.String.sval === 'ue_audit_guard_chain_predecessor'))
  expect(callable).toHaveLength(1)
  expect(callable[0].grantees.map((role:{RoleSpec:{rolename:string}}) => role.RoleSpec.rolename)).toEqual(['ue_v2_owner'])
  expect(grants.filter(grant => grant.objtype === 'OBJECT_TABLE')).toHaveLength(1)
})
it('the guard inspector rejects runtime execution, weakened headers and changed context or predecessor enforcement', () => {
  expect(canonicalAuditChainGuardViolations([validGuard()])).toEqual([])
  expect(canonicalAuditChainGuardViolations([])).not.toEqual([])
  for (const change of [
    {body:CANONICAL_AUDIT_CHAIN_GUARD_BODY.replace('NEW.previous_hash IS DISTINCT FROM complete_head','false')},
    {body:CANONICAL_AUDIT_CHAIN_GUARD_BODY.replace("TG_TABLE_SCHEMA<>'public'",'false')},
    {body:CANONICAL_AUDIT_CHAIN_GUARD_BODY.replace("caller='ue_v2_owner'","current_user='nzila_auth_org_authority_reader'")},
    {body:CANONICAL_AUDIT_CHAIN_GUARD_BODY.replace("NOT IN('read committed','read uncommitted','serializable')","NOT IN('read committed','read uncommitted','repeatable read','serializable')")},
    {callers:[CANONICAL_AUDIT_HEAD_OWNER,'ue_v2_owner','union_eyes_runtime'].sort()},
    {callers:['PUBLIC']}, {owner:'ue_v2_owner'}, {owner_closed:false}, {prosecdef:false},
    {proconfig:['search_path=public']}, {provolatile:'s'}, {proisstrict:true}, {proparallel:'s'},
    {pronargdefaults:1}, {defaults:'NULL'}, {args:'extra text'}, {proargnames:['extra']}, {no_grant_options:false},
  ]) expect(canonicalAuditChainGuardViolations([{...validGuard(),...change}])).not.toEqual([])
})
it('the trigger inspector rejects disabled, deferred, conditional, foreign, argument or column-dependent triggers', () => {
  expect(canonicalAuditChainTriggerViolations([validTrigger()])).toEqual([])
  expect(canonicalAuditChainTriggerViolations([])).not.toEqual([])
  expect(canonicalAuditChainTriggerViolations([validTrigger(),validTrigger()])).not.toEqual([])
  for (const change of [
    {schema:'other'}, {table_name:'other'}, {table_owner:'union_eyes_runtime'}, {name:'other'},
    {function_schema:'pg_temp'}, {function_name:'other'}, {tgtype:5}, {tgenabled:'D'},
    {tgdeferrable:true}, {tginitdeferred:true}, {is_constraint:true}, {has_condition:true},
    {columns:'1'}, {args_hex:'00'}, {old_table:'old_rows'}, {new_table:'new_rows'}, {tgisinternal:true},
  ]) expect(canonicalAuditChainTriggerViolations([{...validTrigger(),...change}])).not.toEqual([])
})
it('the complete family requires all three typed facets and refuses missing, duplicate or substituted head, guard and trigger evidence', () => {
  const rows = validFamily()
  expect(canonicalAuditFamilyViolations(rows)).toEqual([])
  for (const facet of [0,1,2]) {
    expect(canonicalAuditFamilyViolations(rows.filter(row => row.source_facet !== facet))).not.toEqual([])
    expect(canonicalAuditFamilyViolations([...rows,rows[facet]])).not.toEqual([])
  }
  for (const row of [{source_facet:3,source_row:{}},{source_facet:0,source_row:'{}'},{source_facet:1,source_row:[]}])
    expect(canonicalAuditFamilyViolations([row])).not.toEqual([])
})
