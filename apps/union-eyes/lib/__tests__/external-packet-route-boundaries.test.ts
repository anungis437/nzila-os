/** Reviewed service delegation is source evidence; it never grants an HTTP or case permission. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { delegatedRouteBoundaries } from '../../scripts/lib/route-coverage-scan'
import { EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS, compileExternalPacketLifecycleSql } from '../representation-workflows/external-packet-lifecycle-program'
import { EXTERNAL_PACKET_PREPARE_BODY, EXTERNAL_PACKET_REQUEST_AUDIT_BODY, compileExternalPacketPrepareSql } from '../representation-workflows/external-packet-prepare-program'
import { EXTERNAL_PACKET_CURRENT_PARTY_BODY } from '../../db/auth/external-packet-party'

const root = join(import.meta.dirname, '../..')
const read = (file: string) => readFileSync(join(root, file), 'utf8')
const declaration = (text: string, name: string) => {
  const file = ts.createSourceFile('service.ts', text, ts.ScriptTarget.Latest, true)
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement.getText(file)
    if (ts.isVariableStatement(statement)) for (const value of statement.declarationList.declarations)
      if (ts.isIdentifier(value.name) && value.name.text === name) return value.getText(file)
  }
  throw Error('Missing actual source declaration: '+name)
}
const prepare = '@/lib/representation-workflows/external-packet-prepare-service'
const lifecycle = '@/lib/representation-workflows/external-packet-lifecycle-service'
const release = '@/lib/representation-workflows/external-packet-release-service'

describe('exact external packet route delegation', () => {
  it('distinguishes actual preparation kernel checks from named-party purpose service authority', () => {
    const prepared = delegatedRouteBoundaries(read('app/api/grievances/[id]/external-packets/route.ts'))
    expect(prepared.map(boundary => boundary.calls).flat().sort()).toEqual(['externalPacketChoices', 'prepareExternalPacket'])
    expect(prepared.every(boundary => boundary.kernel && !boundary.factory)).toBe(true)
    for (const suffix of ['route.ts', '[id]/route.ts', '[id]/actions/route.ts', '[id]/download/route.ts']) {
      const bound = delegatedRouteBoundaries(read('app/api/representation/external-packets/'+suffix))
      expect(bound.length).toBeGreaterThan(0)
      expect(bound.every(boundary => !boundary.kernel && !boundary.factory && boundary.subordinate === 'EXTERNAL_AUTHORITY')).toBe(true)
    }
  })
  it('binds reviewed audit only to the invoked mutating service call, never a sibling read or the module name', () => {
    const source = `import { readExternalPacket, consentExternalPacket } from '${lifecycle}';
      export const GET = () => readExternalPacket(actor,id);
      export const POST = () => consentExternalPacket(actor,id,input);`
    expect(delegatedRouteBoundaries(source, 'GET').some(boundary => boundary.audit)).toBe(false)
    expect(delegatedRouteBoundaries(source, 'POST').map(boundary => boundary.audit)).toEqual(['ATOMIC_SERVICE'])
    expect(delegatedRouteBoundaries(source.replace('consentExternalPacket(actor,id,input)', 'otherEffect()'), 'POST')).toEqual([])
  })
  it('supports the actual imported alias but refuses lookalikes, unused imports, comments and shadowed calls', () => {
    const imported = `import { releaseExternalPacket as deliver } from '${release}';`
    expect(delegatedRouteBoundaries(`${imported} export const POST=()=>deliver(actor,id,input)`)[0]).toMatchObject({ kernel: false, subordinate: 'EXTERNAL_AUTHORITY', audit: 'ATOMIC_SERVICE' })
    for (const source of [
      `import { releaseExternalPacket as deliver } from '@/lib/unreviewed'; export const POST=()=>deliver(actor,id,input)`,
      `${imported} export const POST=()=>null`,
      `${imported} function unused(){return deliver(actor,id,input)} export const POST=()=>null`,
      `${imported} export const POST=()=> 'deliver(actor,id,input)'`,
      `${imported} export const POST=(deliver)=>deliver(actor,id,input)`,
      `${imported} export const POST=()=>{const deliver=other; return deliver(actor,id,input)}`,
    ]) expect(delegatedRouteBoundaries(source), source).toEqual([])
    expect(delegatedRouteBoundaries(`import { externalPacketChoices } from '${prepare}'; export const GET=()=>externalPacketChoices(actor,id,input)`)[0].audit).toBeUndefined()
  })
})

describe('actual delegated source obligations', () => {
  const service = read('lib/representation-workflows/external-packet-lifecycle-service.ts')
  it('preserves the actual session actor and current tenant before every purpose RPC', () => {
    const actor = declaration(service, 'externalPacketActorIn')
    expect(actor).toContain('await bindSessionActor(exec,actor.userId)')
    expect(actor).toContain("current_setting('app.current_org_id',true)")
    expect(actor).toContain('org!==actor.organizationId')
    for (const [name, inner] of [
      ['readExternalPacket','readExternalPacketIn'], ['listExternalPackets','listExternalPacketsIn'],
      ['consentExternalPacket','consentExternalPacketIn'], ['approveExternalPacket','approveExternalPacketIn'],
      ['issueExternalPacket','issueExternalPacketIn'], ['revokeExternalPacket','revokeExternalPacketIn'],
      ['acknowledgeExternalPacket','acknowledgeExternalPacketIn'],
    ]) {
      const wrapper = declaration(service, name)
      expect(wrapper, name).toContain('withRLSContext({organizationId:actor.organizationId}')
      expect(wrapper, name).toContain(`${inner}(tx,actor,`)
    }
    expect(EXTERNAL_PACKET_CURRENT_PARTY_BODY).toContain('user_management.auth_business_org_authorized(actual_org,NULL::text[]) IS NOT TRUE')
    expect(EXTERNAL_PACKET_CURRENT_PARTY_BODY).toContain("actual_org=(q->>'representativeOrganizationId')::uuid AND actor=(q->>'representativeUserId')")
    expect(EXTERNAL_PACKET_CURRENT_PARTY_BODY).toContain("IS DISTINCT FROM 'national_lro_handoff'")
    expect(EXTERNAL_PACKET_CURRENT_PARTY_BODY).not.toContain("set_config('app.current_user_id'")
    expect(EXTERNAL_PACKET_CURRENT_PARTY_BODY).not.toContain("set_config('app.current_org_id'")
  })
  it('retains the preparation kernel decisions on the same executor as its immutable request and audit constructor', () => {
    const source = read('lib/representation-workflows/external-packet-prepare-service.ts')
    const body = declaration(source, 'prepareExternalPacketIn')
    expect(body).toContain("decideCase(tx,{...actor,caseId,action:'case:read_internal'})")
    expect(body).toContain("decideCase(tx,{...actor,caseId,action:'case:export_sealed_evidence'})")
    expect(body).toContain('await externalPacketActorIn(tx,actor)')
    expect(body).toContain('await openApprovalRequest(exec,')
    expect(body).toContain('public.ue_external_packet_prepare_v1(')
    expect(EXTERNAL_PACKET_PREPARE_BODY).toContain('INSERT INTO public.ue_external_packet_requests')
    expect(EXTERNAL_PACKET_PREPARE_BODY).toContain('PERFORM public.ue_external_packet_append_request_audit_v1(')
    expect(EXTERNAL_PACKET_REQUEST_AUDIT_BODY).toContain('NOT EXISTS(SELECT FROM public.audit_logs')
    expect(compileExternalPacketPrepareSql()).toMatch(/CREATE CONSTRAINT TRIGGER[\s\S]*?DEFERRABLE INITIALLY DEFERRED/)
    expect(read('lib/representation-workflows/external-packet-choice-program.ts')).toContain('public.ue_external_packet_actual_export_v1(org,source_case) IS NOT TRUE')
  })
  it('retains immutable party-specific events and mandatory same-transaction audit without generic cross-tenant insertion rights', () => {
    const append = declaration(service, 'appendExternalPacketEventIn')
    expect(append).toContain('await externalPacketActorIn(tx,actor)')
    expect(append).toContain('public.ue_external_packet_append_v1(')
    const fn = (name: string) => {
      const value = EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS.find(fn => fn.name === name)
      if (!value) throw Error('Missing source function: '+name)
      return value
    }
    expect(fn('ue_external_packet_append_v1').body).toContain('public.ue_external_packet_current_party_v1(requested_request_id)')
    expect(fn('ue_external_packet_append_v1').body).toContain('public.ue_external_packet_event_allowed_v1(')
    expect(fn('ue_external_packet_append_v1').body).toContain('INSERT INTO public.ue_external_packet_events')
    expect(fn('ue_external_packet_append_v1').body).toContain('PERFORM public.ue_external_packet_append_event_audit_v1(')
    for (const name of ['ue_external_packet_append_event_audit_v1', 'ue_external_packet_append_request_audit_v1']) {
      expect(fn(name).callers).toEqual([])
      expect(fn(name).body).toContain('INSERT INTO public.audit_logs')
      expect(fn(name).body).toContain('EXTERNAL_AUDIT_CONTEXT_REQUIRED')
      expect(fn(name).body).toContain('ue.external_packet_org')
      expect(fn(name).body).not.toContain('ue.external_read_org')
    }
    expect(fn('ue_check_external_packet_event_audit_v1').body).toContain('NOT EXISTS(SELECT FROM public.audit_logs')
    expect(compileExternalPacketLifecycleSql()).toMatch(/CREATE CONSTRAINT TRIGGER ue_external_packet_event_audit[\s\S]*?DEFERRABLE INITIALLY DEFERRED/)
  })
  it('commits the named-recipient release constructor before the route can return any bytes', () => {
    const source = read('lib/representation-workflows/external-packet-release-service.ts')
    expect(declaration(source, 'releaseExternalPacket')).toContain('withRLSContext({organizationId:actor.organizationId}')
    const body = declaration(source, 'releaseExternalPacketIn')
    expect(body).toContain("view.party!=='recipient'||!view.permissions.canDownload")
    expect(body).toContain('actor.organizationId!==view.binding.representativeOrganizationId')
    expect(body).toContain('const current=await readExternalPacketIn(tx,actor,view.requestId)')
    expect(body).toContain('await appendExternalPacketEventIn(tx,actor,view,')
    expect(body.indexOf('await appendExternalPacketEventIn')).toBeLessThan(body.lastIndexOf('return{bytes:'))
    const route = read('app/api/representation/external-packets/[id]/download/route.ts')
    expect(route.indexOf('await releaseExternalPacket(')).toBeLessThan(route.indexOf('return new NextResponse('))
  })
})
