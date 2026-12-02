import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CURRENT_POLICY_SOURCE_VERSION, assertPolicySourceArtifactBytes, assertPolicySourceBinding,
  completePolicySourceViolations, currentPolicyDependencyScope, policySourceInputs, type PolicySourceBinding,
} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'

const scope=['public.protected_records']
const tables=[{name:'protected_records',columns:[{name:'organization_id',type:'uuid',notNull:true},{name:'actor',type:'text',notNull:true}]}]
const tenant=`CREATE POLICY tenant_read ON public.protected_records FOR SELECT TO union_eyes_runtime USING(organization_id::text=current_setting('app.current_org_id',true));`
const companion=`CREATE POLICY purpose_write ON public.protected_records AS RESTRICTIVE FOR INSERT TO union_eyes_runtime WITH CHECK(actor=current_setting('app.current_user_id',true));`
it('admits only lossless PG16 array-cast and pure-AND policy reparsing',async()=>{
 const original=(await binding()).policies.find(p=>p.command==='r')!
 const prefix="((organization_id)::text = current_setting('app.current_org_id'::text, true))"
 const source={...original,using:`((${prefix} AND (actor <> ''::text)) AND ((actor)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[])))`}
 const restored={...source,using:`(${prefix} AND (actor <> ''::text) AND ((actor)::text = ANY (ARRAY[('a'::character varying)::text, ('b'::character varying)::text])))`}
 expect(completePolicySourceViolations([source],[restored],scope)).toEqual([])
 for(const changed of[
   {...restored,using:restored.using.replace("'b'::character varying","'foreign'::character varying")},
   {...restored,using:restored.using.replaceAll(' AND ',' OR ')},
   {...restored,using:prefix},
   {...restored,roles:['PUBLIC']},
   {...restored,permissive:!restored.permissive},
 ])expect(completePolicySourceViolations([source],[changed],scope)).toEqual(['complete source policy geometry or body differs'])
 expect(completePolicySourceViolations([source],[restored,{...restored,name:'unreviewed'}],scope).length).toBeGreaterThan(0)
})
async function binding():Promise<PolicySourceBinding>{
  const source=await policySourceInputs([tenant,companion],scope,tables)
  return {version:CURRENT_POLICY_SOURCE_VERSION,postgresMajor:16,sourceSha256:source.sourceSha256,schemaTypesSha256:source.schemaTypesSha256,
    policies:source.policies.map(policy=>({...policy,using:policy.command==='r'?"((organization_id)::text = current_setting('app.current_org_id'::text, true))":null,
      check:policy.command==='a'?"(actor = current_setting('app.current_user_id'::text, true))":null}))}
}
describe('whole-programme source policy contract',()=>{
  it('includes both generic tenant and purpose policies from the actual ordered programmes',async()=>{
    const source=await policySourceInputs([tenant,companion],scope,tables)
    expect(source.policies.map(policy=>[policy.name,policy.command,policy.permissive])).toEqual([['purpose_write','a',false],['tenant_read','r',true]])
    expect(await assertPolicySourceBinding([tenant,companion],scope,tables,await binding())).toHaveLength(2)
    const whitespace=await policySourceInputs(['\n'+tenant,'\n\n'+companion],scope,tables)
    expect(whitespace.sourceSha256).toBe(source.sourceSha256)
    const publicSource=await policySourceInputs([tenant.replace('TO union_eyes_runtime','TO PUBLIC,union_eyes_runtime')],scope,tables)
    expect(publicSource.policies[0].roles).toEqual(['PUBLIC'])
  })
  it('binds every source predicate, column type, role and complete policy identity before publication',async()=>{
    const artifact=await binding()
    await expect(assertPolicySourceBinding([tenant.replace("current_setting('app.current_org_id',true)","'foreign'"),companion],scope,tables,artifact)).rejects.toThrow('BINDING_DRIFT')
    await expect(assertPolicySourceBinding([tenant,companion],scope,[{...tables[0],columns:tables[0].columns.map(column=>({...column,type:'text'}))}],artifact)).rejects.toThrow('BINDING_DRIFT')
    for(const mutate of[(value:PolicySourceBinding)=>{value.policies=value.policies.slice(1)},(value:PolicySourceBinding)=>{value.policies[0].roles=['PUBLIC']},(value:PolicySourceBinding)=>{value.policies=[...value.policies,value.policies[0]]}]){
      const changed=structuredClone(artifact);mutate(changed)
      await expect(assertPolicySourceBinding([tenant,companion],scope,tables,changed)).rejects.toThrow('COMPLETE_GEOMETRY_DRIFT')
    }
  })
  it('refuses undeclared source replacement, duplicate producers, hidden conditional policies and missing table types',async()=>{
    await expect(policySourceInputs([tenant,tenant],scope,tables)).rejects.toThrow('DUPLICATE_OR_INVALID_IDENTITY')
    await expect(policySourceInputs([tenant,'ALTER POLICY tenant_read ON public.protected_records USING(true)'],scope,tables)).rejects.toThrow('ALTER_REQUIRES_REVIEWED_PRODUCER')
    await expect(policySourceInputs(['DO $$BEGIN CREATE POLICY hidden ON public.protected_records USING(true);END$$'],scope,tables)).rejects.toThrow('NESTED_POLICY_REQUIRES_PRODUCER')
    await expect(policySourceInputs([tenant],scope,[])).rejects.toThrow('EXACT_TABLE_REQUIRED')
    const replaced=await policySourceInputs([tenant,'DROP POLICY tenant_read ON public.protected_records;',tenant],scope,tables)
    expect(replaced.policies).toHaveLength(1)
  })
  it('pins published deparse bytes and refuses target body, OR-widening policy, role and multiplicity drift',async()=>{
    const artifact=await binding(),bytes=JSON.stringify(artifact),hash=createHash('sha256').update(bytes).digest('hex')
    expect(()=>assertPolicySourceArtifactBytes(bytes,hash)).not.toThrow()
    expect(()=>assertPolicySourceArtifactBytes(bytes+' ',hash)).toThrow('COMMITTED_BYTES_DRIFT')
    expect(()=>assertPolicySourceArtifactBytes(bytes,undefined)).toThrow('COMMITTED_BYTES_DRIFT')
    expect(completePolicySourceViolations(artifact.policies,artifact.policies,scope)).toEqual([])
    const transported=artifact.policies.map(policy=>({check:policy.check,using:policy.using,roles:policy.roles,permissive:policy.permissive,command:policy.command,name:policy.name,table:policy.table,schema:policy.schema}))
    expect(completePolicySourceViolations(artifact.policies,transported,scope)).toEqual([])
    for(const mutation of[
      [...artifact.policies,{...artifact.policies[0],name:'unreviewed_or',permissive:true,check:'true'}],
      artifact.policies.map((policy,index)=>index===0?{...policy,check:'true'}:policy),
      artifact.policies.map((policy,index)=>index===0?{...policy,roles:['PUBLIC']}:policy),
      [...artifact.policies,artifact.policies[0]],
    ]) expect(completePolicySourceViolations(artifact.policies,mutation,scope).length).toBeGreaterThan(0)
  })
})

it('derives full helper and physical dependencies from source rather than a closed programme count',async()=>{
 const source=await projectCurrentCompilerSecurity([
  'GRANT SELECT(id) ON public.authority_parent TO purpose_reader;',
  'GRANT SELECT ON public.other_private_parent TO private_worker;',
  'GRANT SELECT ON public.ordinary_business TO union_eyes_runtime;',
  'GRANT SELECT ON public.ordinary_business TO union_eyes_system;',
  'GRANT SELECT ON public.ordinary_business TO ue_v2_owner;',
  'GRANT SELECT ON user_management.identities TO private_worker;',
 ])
 const result=currentPolicyDependencyScope(['public.declared_scope'],[...source.columnGrants,...source.tableGrants],[{schema:'public',table_name:'guarded_parent'},{schema:'public',table_name:'authority_parent'}])
 expect(result).toEqual(['public.authority_parent','public.declared_scope','public.guarded_parent','public.other_private_parent'])
 expect(currentPolicyDependencyScope(result,[...source.columnGrants,...source.tableGrants],[])).toEqual(result)
})

it('rechecks changed policy source and column types after repeated projections without trusting returned objects', async () => {
 const programs=[tenant,companion],types=structuredClone(tables),artifact=await binding()
 const original=await policySourceInputs(programs,scope,types)
 const returned=await policySourceInputs(programs,scope,types)
 returned.policies[0].roles=['PUBLIC'];returned.sourceSha256='0'.repeat(64)
 expect(await policySourceInputs(programs,scope,types)).toEqual(original)
 programs[0]=tenant.replace('TO union_eyes_runtime','TO PUBLIC')
 await expect(assertPolicySourceBinding(programs,scope,types,artifact)).rejects.toThrow('BINDING_DRIFT')
 programs[0]=tenant;types[0].columns[0].type='text'
 await expect(assertPolicySourceBinding(programs,scope,types,artifact)).rejects.toThrow('BINDING_DRIFT')
 for(let attempt=0;attempt<2;attempt++)await expect(policySourceInputs([tenant,tenant],scope,tables)).rejects.toThrow('DUPLICATE_OR_INVALID_IDENTITY')
 expect(await policySourceInputs([tenant,companion],scope,tables)).toEqual(original)
})
