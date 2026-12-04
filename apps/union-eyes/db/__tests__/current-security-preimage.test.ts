import path from 'node:path'
import {readFileSync} from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  planLegacyAuthPolicyReplacement, planLegacyJournalReplacement, readLegacySecurityReferences,
  planLegacyFrameworkFunctionReplacement, planExistingFrameworkPolicies,
  planLegacyFrameworkLedgerPolicy, frameworkPolicyPreimageQuery,
  planLegacyPhysicalFunctionAdoption, sourceQuarantinedPhysicalDescriptor,physicalQuarantineAnchorDescriptor,
  type LegacyAuthPolicy, type LegacyJournalFunction, type LegacyJournalTrigger,
} from '../../../../tooling/scripts/lib/union-eyes-current-security-preimage'
import { projectCurrentCompilerSecurity } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { AUTHORITY_PHYSICAL_GUARDS } from '../auth/authority-physical-guards'
import { ENTERPRISE_WORKFLOW_GUARDS } from '../auth/enterprise-workflow-guards'
import {createHash} from 'node:crypto'
import { compileGuardFunction, type PhysicalGuardContract } from '../auth/physical-guard-catalog'
import {compileAuthBootstrapSql} from '../../scripts/bootstrap-v2/auth-sql'
import {parseSql} from '../../scripts/lib/sql-census/parse'

const root = path.resolve(import.meta.dirname, '../../../..')
const reference = readLegacySecurityReferences(root)['apps/union-eyes/db/migrations-platform/0049_claim_status_transitions.sql']
const owner = 'uev2admin'
async function journal() {
  const source = await projectCurrentCompilerSecurity([reference], owner, { immutableReferenceOnly: true })
  const functions: LegacyJournalFunction[] = source.functions.map(fn => ({
    name: fn.name, owner: fn.owner,
    body: reference.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn.name}\\(\\) RETURNS trigger[\\s\\S]*?AS \\$fn\\$([\\s\\S]*?)\\$fn\\$;`))![1],
    language: fn.language, returns: fn.returns, args: '', definer: fn.definer,
    volatility: fn.volatility, config: fn.config, strict: fn.strict, leakproof: fn.leakproof,
    returns_set: fn.returnsSet, execute_acl: fn.executeAcl,
  }))
  const triggers: LegacyJournalTrigger[] = functions.map(fn => ({
    table_schema: 'public', table_name: 'claims', name: fn.name, function_name: fn.name, function_schema: 'public',
    tgtype: fn.definer ? 21 : 23, tgenabled: 'O', tgdeferrable: false, tginitdeferred: false,
    columns: fn.definer ? ['status'] : [], has_condition: false, args_hex: '',
  }))
  return { functions, triggers }
}
const self = "((user_id)::text = current_setting('app.current_user_id'::text, true))"
const auth: LegacyAuthPolicy[] = [
  ['users','ue_auth_users_self_select','r','union_eyes_runtime',self,null],
  ['organization_users','ue_auth_organization_users_self_select','r','union_eyes_runtime',self,null],
  ['users','ue_auth_bootstrap_users_select_system','r','union_eyes_system','true',null],
  ['users','ue_auth_bootstrap_users_update_system','w','union_eyes_system','true','true'],
  ['organization_users','ue_auth_bootstrap_organization_users_system','r','union_eyes_system','true',null],
  ['auth_audit_log','ue_auth_bootstrap_audit_system','*','union_eyes_system','true','true'],
  ['mfa_totp','ue_auth_bootstrap_mfa_system','r','union_eyes_system','true',null],
  ['org_auth_policies','ue_auth_bootstrap_org_policies_system','r','union_eyes_system','true',null],
  ['user_sessions','ue_auth_bootstrap_sessions_system','*','union_eyes_system','true','true'],
  ['users','ue_framework_authority_reader_select','r','ue_framework_authority_reader','true',null],
  ['user_sessions','ue_framework_authority_reader_select','r','ue_framework_authority_reader','true',null],
].map(([table_name,name,cmd,role,qual,with_check]) => ({ table_name: table_name!, name: name!, cmd: cmd!, roles: [role!], qual, with_check, permissive: true }))

describe('exact released legacy security preimages', () => {
  it('reads immutable reference bytes and retires exactly the two original journal writers', async () => {
    const { functions, triggers } = await journal()
    expect(planLegacyJournalReplacement(reference, owner, functions, triggers)).toEqual([
      'DROP TRIGGER "ue_claims_stamp_status_changed" ON public.claims',
      'DROP TRIGGER "ue_claims_record_status_transition" ON public.claims',
      'DROP FUNCTION public."ue_claims_stamp_status_changed"()',
      'DROP FUNCTION public."ue_claims_record_status_transition"()',
    ])
  })

  it.each([
    { owner: 'someone_else' }, { body: 'BEGIN RETURN NULL; END;' }, { args: 'uuid' },
    { config: ['search_path=public'] }, { definer: true }, { volatility: 's' },
    { strict: true }, { leakproof: true }, { returns_set: true },
    { execute_acl: [{ role: owner, grantable: false }, { role: 'union_eyes_system', grantable: false }] },
  ])('refuses function preimage drift without replacement', async change => {
    const { functions, triggers } = await journal()
    const index = functions.findIndex(fn => fn.name === 'ue_claims_stamp_status_changed')
    functions[index] = { ...functions[index], ...change }
    expect(() => planLegacyJournalReplacement(reference, owner, functions, triggers)).toThrow(/preimage differs/)
  })

  it.each([
    { tgtype: 17 }, { tgenabled: 'D' }, { tgdeferrable: true }, { columns: ['organization_id'] },
    { function_schema: 'pg_temp' }, { table_schema: 'pg_temp' }, { has_condition: true }, { args_hex: '00' },
  ])('refuses trigger drift without dropping it', async change => {
    const { functions, triggers } = await journal()
    triggers[0] = { ...triggers[0], ...change }
    expect(() => planLegacyJournalReplacement(reference, owner, functions, triggers)).toThrow(/preimage differs/)
  })

  it('refuses missing or extra journal functions and triggers', async () => {
    const { functions, triggers } = await journal()
    for (const [f,t] of [[functions.slice(1),triggers],[functions,triggers.slice(1)],[functions.concat(functions[0]),triggers]] as const)
      expect(() => planLegacyJournalReplacement(reference, owner, f, t)).toThrow(/preimage/)
  })

  it('retires exactly the known auth policies and rejects unknown, partial or changed policies', () => {
    expect(planLegacyAuthPolicyReplacement(auth)).toHaveLength(11)
    for (const rows of [auth.slice(1), auth.concat(auth[0]), auth.map((row,i) => i ? row : { ...row, qual: 'true' }), auth.map((row,i) => i ? row : { ...row, roles: ['PUBLIC'] })])
      expect(() => planLegacyAuthPolicyReplacement(rows)).toThrow(/preimage/)
  })

  it('upgrades only exact released framework functions using parsed current statements', async () => {
    const released = readLegacySecurityReferences(root)['apps/union-eyes/db/migrations-cache/0017_snapshot_authority_reconciliation.sql']
    const declarations = [...released.matchAll(/EXECUTE \$fn\$([\s\S]*?)\$fn\$;/g)].map(match => match[1])
    const metadata = [...released.matchAll(/EXECUTE '((?:[^']|'')*)';/g)].map(match => match[1].replaceAll("''", "'"))
      .filter(statement => /^(ALTER FUNCTION|REVOKE ALL ON FUNCTION|GRANT EXECUTE ON FUNCTION) user_management\.ue_framework_(actor|admin)_authorized\(\)/.test(statement))
    const expected = await projectCurrentCompilerSecurity([...declarations,...metadata], owner, { immutableReferenceOnly: true })
    const actual = expected.functions.map(fn => ({ ...fn, body: declarations.find(sql => sql.includes(fn.name))!.match(/AS \$body\$([\s\S]*?)\$body\$/)![1] }))
    const current = ['actor','admin'].map(kind => `CREATE FUNCTION user_management.ue_framework_${kind}_authorized() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $new$ SELECT true $new$;`).join('\n')
    const replacement = await planLegacyFrameworkFunctionReplacement(root, current, actual)
    expect(replacement).toHaveLength(2)
    expect(replacement.every(row => row.replacementSql.startsWith('CREATE OR REPLACE FUNCTION'))).toBe(true)
    for (const change of [{ body: 'SELECT true' }, { owner: 'other' }, { signature: 'user_management.ue_framework_actor_authorized(text)' }, { config: ['search_path=public'] }, { volatility: 'v' }, { executeAcl: [{role:'PUBLIC',grantable:false}] }])
      await expect(planLegacyFrameworkFunctionReplacement(root,current,[{...actual[0],...change},actual[1]])).rejects.toThrow(/preimage/)
    await expect(planLegacyFrameworkFunctionReplacement(root,current,actual.concat(actual[0]))).rejects.toThrow(/preimage/)
  })

  it('adopts only structurally identical current framework policies and exact source identities', async () => {
    const current = `CREATE POLICY ue_framework_identity_select ON public.auth_user FOR SELECT TO ue_framework_identity
      USING(user_management.ue_framework_actor_authorized() AND (username='member' AND is_active));`
    const row = { schema:'public',table:'auth_user',name:'ue_framework_identity_select',command:'r',permissive:true,roles:['ue_framework_identity'],using:"user_management.ue_framework_actor_authorized() AND ((username)::text = 'member'::text) AND is_active",check:null }
    expect(await planExistingFrameworkPolicies(current,[row])).toHaveLength(1)
    for (const change of [{using:'true'}, {using:row.using+' OR true'}, {using:row.using.replace('member','other')}, {roles:['union_eyes_runtime']}, {command:'*'}, {permissive:false}, {check:'true'}])
      await expect(planExistingFrameworkPolicies(current,[{...row,...change}])).rejects.toThrow(/preimage/)
    await expect(planExistingFrameworkPolicies(current,[row,{...row,name:'unknown'}])).rejects.toThrow(/Unexpected/)
    await expect(planExistingFrameworkPolicies(current,[row,row])).rejects.toThrow(/preimage/)
    await expect(planExistingFrameworkPolicies(current,[{...row,table:'outside_expected_table'}])).rejects.toThrow(/Unexpected/)
    const query = await frameworkPolicyPreimageQuery(current)
    expect(query).toContain("c.relname IN('auth_user','django_migrations')")
    expect(query).toContain("r.rolname LIKE 'ue_framework_%'")
  })

  it('retires only the exact inherited migration recorder policy while preserving its table', () => {
    const row = {schema:'public',table:'django_migrations',name:'ue_framework_admin',command:'*',permissive:true,roles:['ue_framework_admin'],using:'user_management.ue_framework_admin_authorized()',check:'user_management.ue_framework_admin_authorized()'}
    expect(planLegacyFrameworkLedgerPolicy(root,[row])).toEqual(['DROP POLICY "ue_framework_admin" ON public."django_migrations"'])
    for (const changed of [{...row,using:'true'},{...row,roles:['union_eyes_system']},{...row,name:'unreviewed'}])
      expect(()=>planLegacyFrameworkLedgerPolicy(root,[changed])).toThrow(/preimage/)
    expect(()=>planLegacyFrameworkLedgerPolicy(root,[row,row])).toThrow(/preimage/)
  })

  it('adopts released authority functions by metadata only and rejects altered preimages', async()=>{
    const sources=AUTHORITY_PHYSICAL_GUARDS.references.map(ref=>readFileSync(path.join(root,ref.path),'utf8'))
    const projected=await projectCurrentCompilerSecurity(sources,owner,{immutableReferenceOnly:true})
    const bodies=new Map<string,string>()
    for(const sql of sources){
      const parsed=await parseSql(sql)
      if(!parsed.ok)throw new Error('Released reference must parse')
      for(const node of parsed.statements){
        const fn=node.CreateFunctionStmt
        if(fn)bodies.set(fn.funcname.at(-1).String.sval,fn.options.find((o:Record<string,Record<string,unknown>>)=>o.DefElem.defname==='as').DefElem.arg.List.items[0].String.sval)
      }
    }
    const actual=projected.functions.map(fn=>({...fn,body:bodies.get(fn.name)!}))
    const plan=await planLegacyPhysicalFunctionAdoption(root,AUTHORITY_PHYSICAL_GUARDS,actual,owner)
    expect(plan.adoptedNames.length).toBeGreaterThan(8)
    expect(plan.statements.every(sql=>/^(ALTER FUNCTION|REVOKE ALL ON FUNCTION|GRANT EXECUTE ON FUNCTION)/.test(sql))).toBe(true)
    const target=actual.find(row=>plan.adoptedNames.includes(`public.${row.name}`))!
    for(const change of [{body:'BEGIN RETURN NULL; END;'}, {owner:'other'}, {config:['search_path=public']}, {volatility:'s'}, {executeAcl:[{role:'PUBLIC',grantable:true}]}]){
      const changed=actual.map(row=>row===target?{...row,...change}:row)
      await expect(planLegacyPhysicalFunctionAdoption(root,AUTHORITY_PHYSICAL_GUARDS,changed,owner)).rejects.toThrow(/preimage/)
    }
    await expect(planLegacyPhysicalFunctionAdoption(root,AUTHORITY_PHYSICAL_GUARDS,actual.concat({...target,signature:'public.'+target.name+'(uuid)'}),owner)).rejects.toThrow(/preimage/)
  })

  it('adopts migration-born workflow functions only from exact released declarations and refuses partial current-only programmes', async () => {
    const adopted:string[] = []
    for (const contract of ENTERPRISE_WORKFLOW_GUARDS) {
      const sources = contract.references.map(ref => readFileSync(path.join(root, ref.path), 'utf8'))
      const projected = await projectCurrentCompilerSecurity(sources, owner, { immutableReferenceOnly: true })
      const bodies = new Map<string, string>()
      for (const sql of sources) {
        const parsed = await parseSql(sql)
        if (!parsed.ok) throw new Error('Immutable workflow reference must parse')
        for (const node of parsed.statements) {
          const fn = node.CreateFunctionStmt
          if (fn) bodies.set(fn.funcname.at(-1).String.sval,
            fn.options.find((option: Record<string, Record<string, unknown>>) => option.DefElem.defname === 'as').DefElem.arg.List.items[0].String.sval)
        }
      }
      const actual = projected.functions.map(fn => ({ ...fn, body: bodies.get(fn.name)! }))
      const plan = await planLegacyPhysicalFunctionAdoption(root, contract, actual, owner)
      // Released top-level declarations may be adopted. Current-only functions,
      // including declarations constructed inside a preserving programme, cannot.
      const releasedNames = new Set(projected.functions.map(fn => `${fn.schema}.${fn.name}`))
      const expected = contract.functions.map(fn => `public.${fn.name}`).filter(name => releasedNames.has(name))
      expect(plan.adoptedNames.sort()).toEqual(expected.sort())
      for (const fn of contract.functions.filter(fn => !releasedNames.has(`public.${fn.name}`))) {
        const current = await projectCurrentCompilerSecurity(compileGuardFunction(fn))
        await expect(planLegacyPhysicalFunctionAdoption(root, contract,
          [...actual, { ...current.functions[0], body: fn.body }], owner)).rejects.toThrow('Partial current physical guard installation refused')
      }
      if (!expected.length) {
        expect(plan.statements).toEqual([])
        continue
      }
      expect(plan.statements.every(sql => /^(ALTER FUNCTION|REVOKE ALL ON FUNCTION|GRANT EXECUTE ON FUNCTION)/.test(sql))).toBe(true)
      adopted.push(...plan.adoptedNames)
      // Shared migration references also declare siblings outside this contract.
      // Mutate an adopted function so every negative case reaches its preimage check.
      const target = actual.find(row => plan.adoptedNames.includes(`${row.schema}.${row.name}`))!
      expect(target).toBeDefined()
      for (const change of [{ body: 'BEGIN RETURN NULL; END;' }, { owner: 'untrusted' },
        { config: ['search_path=public'] }, { executeAcl: [{ role: 'PUBLIC', grantable: true }] }]) {
        await expect(planLegacyPhysicalFunctionAdoption(root, contract,
          actual.map(row => row === target ? { ...row, ...change } : row), owner)).rejects.toThrow(/preimage/)
      }
      await expect(planLegacyPhysicalFunctionAdoption(root, contract,
        actual.concat({ ...target, signature: `public.${target.name}(uuid)` }), owner)).rejects.toThrow(/preimage/)
    }
    expect(new Set(adopted).size).toBe(adopted.length)
    for(const name of ["grievance_handoff_packet_append_only", "grievance_handoff_packet_guard", "procedural_append_only", "procedural_exception_guard", "procedural_grievance_same_org", "procedural_versioned_rule_guard", "procedural_void_only", "representation_append_only", "representation_grievance_same_org", "representation_participant_withdraw_only", "ue_governance_instrument_version_approve_once", "ue_governance_instrument_version_insert", "ue_governance_trusteeship_transition", "ue_imported_document_evidence_guard", "ue_ingestion_batch_manifest_guard", "ue_ingestion_immutable_guard", "ue_integration_credential_guard", "ue_integration_decision_guard", "ue_integration_delivery_guard", "ue_integration_identity_link_guard", "ue_integration_immutable_guard", "ue_integration_outbox_guard", "ue_integration_quarantine_resolution_insert_guard", "ue_integration_receipt_guard", "ue_integration_source_guard"]) expect(adopted).toContain('public.'+name)
  })
})


async function releasedIntakeFixture() {
  const file='apps/union-eyes/db/migrations-platform/0022_document_intake_and_transcription.sql'
  const source=readFileSync(path.join(root,file),'utf8'),parsed=await parseSql(source)
  if(!parsed.ok)throw new Error('Released source must parse')
  const declaration=parsed.statements.find(node=>node.CreateFunctionStmt?.funcname.at(-1).String.sval==='ue_document_intakes_guard')!.CreateFunctionStmt
  const body=declaration.options.find((entry:Record<string,Record<string,unknown>>)=>entry.DefElem.defname==='as').DefElem.arg.List.items[0].String.sval
  const contract:PhysicalGuardContract={source:file,references:[{path:file,sha256:createHash('sha256').update(source).digest('hex')}],tables:['document_intakes'],constraints:[],triggers:[],functions:[{name:'ue_document_intakes_guard',body,returns:'trigger',args:'',volatility:'v',language:'plpgsql',path:'pg_catalog,public',callable:false}]}
  const expected=(await projectCurrentCompilerSecurity([source],owner,{immutableReferenceOnly:true})).functions.find(fn=>fn.name==='ue_document_intakes_guard')!
  const original={...expected,body}
  const quarantined={...original,executeAcl:[{role:owner,grantable:false}]}
  const anchor=await physicalQuarantineAnchorDescriptor(),auth=await parseSql(compileAuthBootstrapSql({rolesPreprovisioned:true,postgresMajor:16}))
  if(!auth.ok)throw new Error('Canonical auth source must parse')
  const anchorDeclaration=auth.statements.find(node=>node.CreateFunctionStmt?.funcname.map((item:Record<string,Record<string,unknown>>)=>item.String.sval).join('.')==='user_management.auth_business_org_authorized')!.CreateFunctionStmt
  const anchorBody=anchorDeclaration.options.find((entry:Record<string,Record<string,unknown>>)=>entry.DefElem.defname==='as').DefElem.arg.List.items[0].String.sval
  return {contract,original,quarantined,anchor:{...anchor,body:anchorBody}}
}

describe('source-derived retained physical function quarantine',()=>{
  it('adopts only exact quarantined legacy metadata behind the full source canonical anchor',async()=>{
    const f=await releasedIntakeFixture()
    expect(sourceQuarantinedPhysicalDescriptor(f.original).executeAcl).toEqual([{role:owner,grantable:false}])
    expect(f.anchor.executeAcl).toEqual([{role:'nzila_auth_org_authority_reader',grantable:false},{role:'ue_external_read_reader',grantable:false},{role:'union_eyes_runtime',grantable:false}])
    const plan=await planLegacyPhysicalFunctionAdoption(root,f.contract,[f.quarantined,f.anchor],owner)
    expect(plan.adoptedNames).toEqual(['public.ue_document_intakes_guard'])
    expect(plan.statements.every(statement=>/^(ALTER FUNCTION|REVOKE ALL ON FUNCTION)/.test(statement))).toBe(true)
    await expect(planLegacyPhysicalFunctionAdoption(root,f.contract,[f.quarantined],owner)).rejects.toThrow(/preimage/)
  })
  it('rejects forged or overloaded anchors and every changed retained function descriptor',async()=>{
    const f=await releasedIntakeFixture()
    for(const delta of [{body:'BEGIN RETURN false; END;'}, {owner:'untrusted'}, {config:['search_path=public']}, {executeAcl:[{role:'PUBLIC',grantable:true}]}])
      await expect(planLegacyPhysicalFunctionAdoption(root,f.contract,[f.quarantined,{...f.anchor,...delta}],owner)).rejects.toThrow(/anchor preimage/)
    await expect(planLegacyPhysicalFunctionAdoption(root,f.contract,[f.quarantined,f.anchor,{...f.anchor,signature:'user_management.auth_business_org_authorized(uuid)'}],owner)).rejects.toThrow(/anchor preimage/)
    for(const delta of [{body:'BEGIN RETURN NEW; END;'}, {owner:'untrusted'}, {config:['search_path=public']},
      {executeAcl:[{role:owner,grantable:false},{role:'PUBLIC',grantable:false}]},{executeAcl:[{role:owner,grantable:false},{role:'union_eyes_runtime',grantable:false}]},
      {executeAcl:[{role:owner,grantable:true}]},{strict:true},{definer:true}])
      await expect(planLegacyPhysicalFunctionAdoption(root,f.contract,[{...f.quarantined,...delta},f.anchor],owner)).rejects.toThrow(/preimage/)
    await expect(planLegacyPhysicalFunctionAdoption(root,f.contract,[f.quarantined,f.anchor,{...f.quarantined,signature:'public.ue_document_intakes_guard(uuid)'}],owner)).rejects.toThrow(/preimage/)
  },60000)
  it('removes only source-declared quarantine recipients and never edits observed or unrelated ACLs',async()=>{
    const f=await releasedIntakeFixture(),source={...f.original,executeAcl:[{role:owner,grantable:false},{role:'PUBLIC',grantable:false},{role:'union_eyes_system',grantable:false},{role:'ue_v2_owner',grantable:false},{role:'unrelated_source_grantee',grantable:false}]}
    const before=structuredClone(source)
    expect(sourceQuarantinedPhysicalDescriptor(source).executeAcl).toEqual([{role:owner,grantable:false},{role:'ue_v2_owner',grantable:false},{role:'unrelated_source_grantee',grantable:false}])
    expect(source).toEqual(before)
  })
})
