/** Actual restricted-login executive packet attestation and named-recipient receipt on an owned qualified-parent forward-upgrade clone.
 * Canonical actors and formal source rows are declared fixture inputs; all assignments/mandates/recusals use production
 * governance/session ceremonies. The transaction adapter and audit-failure injection are explicit test seams.
 * Archive cases use real ClamAV and exact owned in-memory object bytes; original packet assembly fixtures remain declared sources. No served HTTP/cloud storage/provider delivery, institutional/legal policy or staging qualification is asserted. */
import { randomUUID, createHash } from 'node:crypto'
import JSZip from 'jszip'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { beforeAll, afterAll, it, expect, vi } from 'vitest'
import type { RLSTx } from '@/lib/db/with-rls-context'
import {
  withCanonicalTenantScope,
  nestedCanonicalTenantScope,
  canonicalTenantPrincipal,
} from '@/lib/db/canonical-transaction-scope'
import {
  nativeActionUrl,
  withNativeCanonicalActor,
  installNativeBusinessContext,
  closeNativeCanonicalSessions,
} from '@/scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { serializeRawDates } from '@/db/driver-dates'
const state = vi.hoisted(() => ({ failAudit: false, reads: 0, corrupt: false, bytes: new Map<string, Buffer>(),
  gateAction: 'grievance_handoff_packet.packet_executive_attestation',
  waitAfterDownloadAudit: null as Promise<void> | null, onDownloadAudited: null as (() => void) | null }))
// The union signature's kernel check (a live, accepted case:sign_on_behalf delegation from a current executive office) is
// proven against the real kernel in governance-authority-routes.postgres.test.ts; packets only need a signed handoff here.
vi.mock('@/lib/representation-workflows/signing-delegation', () => ({ signingDelegationRefusalIn: async () => null }))
vi.mock('@/lib/documents/intake-storage', () => ({ blobIntakeStorage: {
  read: async (key: string, maximum: number) => {
    state.reads++; const bytes = state.bytes.get(key)
    if (!bytes || bytes.length > maximum) throw new Error('Owned object missing or oversized')
    return state.corrupt ? Buffer.alloc(bytes.length) : Buffer.from(bytes)
  },
} }))
vi.mock('@/db/db', async () => {
  const { getActiveTenantDb } = await import('@/db/tenant-context-storage')
  return {
    db: new Proxy(
      {},
      {
        get(_target, key) {
          const tx = getActiveTenantDb()
          if (!tx) throw new Error('Actual canonical transaction required')
          const value = Reflect.get(tx, key)
          return typeof value === 'function' ? value.bind(tx) : value
        },
      },
    ),
  }
})
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (first: unknown, second?: (tx: RLSTx) => Promise<unknown>) => {
    const principal = canonicalTenantPrincipal()
    const fn = typeof first === 'function' ? first : second
    if (!principal || !fn) throw new Error('Actual canonical tenant/session scope required')
    const org =
      typeof first === 'object' && first !== null
        ? (first as { organizationId?: string }).organizationId
        : principal.organizationId
    const result = await nestedCanonicalTenantScope(principal.userId, org, fn as never)
    if (!result.nested) throw new Error('No bound native transaction')
    return result.value
  },
}))
vi.mock('@/lib/audit/atomic-audit', async (original) => {
  const actual = await original<typeof import('@/lib/audit/atomic-audit')>()
  return {
    ...actual,
    persistAtomicAudit: async (...args: Parameters<typeof actual.persistAtomicAudit>) => {
      await actual.persistAtomicAudit(...args)
      if (args[1].action === state.gateAction && state.waitAfterDownloadAudit) {
        state.onDownloadAudited?.(); await state.waitAfterDownloadAudit
      }
      if (state.failAudit && ['grievance_handoff_packet.assemble', 'grievance_handoff_packet.download', 'grievance_handoff_packet.packet_executive_attestation', 'grievance_handoff_packet.packet_recipient_receipt'].includes(args[1].action))
        throw new Error('Controlled packet audit settlement failure')
    },
  }
})
import { downloadHandoffArchive } from '@/lib/representation-workflows/handoff-archive'
import { verifySeal } from '@/lib/evidence-export'
import {
  assembleHandoffPacket,
  sha256Of,
} from '@/lib/representation-workflows/handoff-packet'
import {
  recordRepresentation,
} from '@/lib/representation-workflows/service'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import {
  adoptGuardedIssuanceRule,
  type GuardedWithin,
} from '@/scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import { ensureOwnDirectoryProfile } from '@/lib/members/own-directory-profile'
import { UserRole } from '@/lib/auth/roles'
import { saveUserSignature } from '@/lib/services/correspondence-service'
import { attestPacket, acknowledgePacket, readPacketLifecycle } from '@/lib/representation-workflows/packet-lifecycle'
import { sealPacketAttestation, sealPacketReceipt, verifiedPacketAttestation, verifiedPacketReceipt, verifiedPacketDownloadEvidence } from '@/lib/representation-workflows/packet-lifecycle-seal'
import { PACKET_RECEIPT_CATALOG_QUERY, packetReceiptAuthorityViolations } from '@/db/auth/packet-lifecycle-authority'
import { PACKET_LIFECYCLE_GUARDS } from '@/db/auth/packet-lifecycle-guards'
import { inspectPhysicalGuards, planPhysicalGuards } from '@/db/auth/physical-guard-catalog'
import { DEFAULT_ISSUANCE_TEMPLATES } from '@/lib/authority/issuance'
import {
  requestIssuanceApproval,
  issueMandate,
  acceptInstrument,
  assignCase,
  revokeCaseAssignment,
} from '@/lib/authority/store/lifecycle'
import { recordApprovalDecision } from '@/lib/authority/store/mutations'
const ORG = randomUUID(),
  FOREIGN = randomUUID(),
  CASE = randomUUID()
const sourceBytes = (kind: string) => Buffer.from(`Synthetic clean actual ${kind} document bytes`)
const sourceHash = (kind: string) => createHash('sha256').update(sourceBytes(kind)).digest('hex')
const documentIds = { working: randomUUID() }
const people = {
  member: randomUUID(),
  officer: randomUUID(),
  handler: randomUUID(),
  recipient: randomUUID(),
  president: randomUUID(),
  vice: randomUUID(),
  treasurer: randomUUID(),
  chief: randomUUID(),
  outsider: randomUUID(),
}
const roles = {
  member: 'member',
  officer: 'officer',
  handler: 'steward',
  recipient: 'steward',
  president: 'president',
  vice: 'vice_president',
  treasurer: 'secretary_treasurer',
  chief: 'chief_steward',
  outsider: 'steward',
}
type Who = keyof typeof people
const actor = (who: Who) => ({ userId: people[who], organizationId: who === 'outsider' ? FOREIGN : ORG })
let operator: pg.Client, runtime: ReturnType<typeof postgres>, recipientRelationship: string, primaryRelationship: string, signatureId: string, otherSignatureId: string
const as = async <T>(who: Who, fn: (tx: RLSTx) => Promise<T>) =>
  withNativeCanonicalActor(people[who], actor(who).organizationId, (binding) =>
    drizzle(runtime).transaction(async (transaction) => {
      const tx = transaction as unknown as RLSTx
      await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`)
      await installNativeBusinessContext((statement) => tx.execute(statement), binding)
      return withCanonicalTenantScope(tx, binding, fn)
    }),
  )
const deps = { memberships: activeMembershipSource }
beforeAll(async () => {
  vi.stubEnv('EVIDENCE_SEAL_KEY', 'owned-native-packet-evidence-secret-20261201')
  vi.stubEnv('NAR_SIGNING_SECRET', 'owned-native-packet-signing-secret-20261201')
  if (!process.env.UE_NATIVE_RUNTIME_URL || !process.env.UE_AUTHORITY_COMBINED_URL)
    throw new Error('Explicit owned upgraded clone and restricted native credentials required')
  const owner = new URL(process.env.UE_AUTHORITY_COMBINED_URL)
  const urls = [
    'UE_NATIVE_RUNTIME_URL',
    'UE_NATIVE_SYSTEM_URL',
    'AUTH_DATABASE_URL',
    'AUTH_SYSTEM_DATABASE_URL',
  ].map((key) => {
    const value = process.env[key]
    if (!value) throw new Error('All four restricted native credentials required')
    return new URL(value)
  })
  if (
    urls.some(
      (u) =>
        u.host !== owner.host ||
        u.pathname !== owner.pathname ||
        u.username === owner.username ||
        !u.password,
    ) ||
    new Set(urls.map((u) => u.username)).size !== 4
  )
    throw new Error('Restricted credentials must be distinct and belong to the same owned clone')
  operator = new pg.Client({ connectionString: process.env.UE_AUTHORITY_COMBINED_URL })
  await operator.connect()
  runtime = postgres(nativeActionUrl('union_eyes_runtime'), { max: 2, onnotice: () => undefined })
  serializeRawDates(runtime)
  for (const org of [ORG, FOREIGN])
    await operator.query(
      `INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
    VALUES($1,'Synthetic packet source fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
      [org, 'packet-' + org],
    )
  for (const who of Object.keys(people) as Who[])
    await seedDeclaredCanonicalActor(
      operator,
      people[who],
      who === 'outsider' ? FOREIGN : ORG,
      roles[who],
    )
  await operator.query(
    `INSERT INTO grievances(id,organization_id,grievance_number,type,status,title,description,created_by,represented_member_user_id,is_group_grievance)
    VALUES($1,$2,$3,'group','draft','Synthetic packet fixture','Internal controlled description',$4::text,$4::text,true)`,
    [CASE, ORG, 'PACKET-' + CASE, people.member],
  )
  // Declared admitted source fixtures exercise reader/classification security, not upload or scanning success.
  for (const kind of ['working'] as const) {
    const documentId = documentIds[kind],
      versionId = randomUUID(),
      intakeId = randomUUID(),
      hash = sourceHash(kind)
    const key = `documents/${ORG}/intake/${intakeId}/0123456789abcdef`
    state.bytes.set(key, sourceBytes(kind))
    await operator.query(
      `INSERT INTO documents(id,organization_id,name,file_url,file_type,mime_type,uploaded_by,title,sha256,contains_medical_sensitive,contains_legal_privilege)
      VALUES($1,$2,$3,'https://invalid.local/never-issued','pdf','application/pdf',$4,$3,$5,$6,$7)`,
      [
        documentId,
        ORG,
        'Synthetic ' + kind,
        people.handler,
        'f'.repeat(64),
        false,
        false,
      ],
    )
    await operator.query(
      'INSERT INTO document_versions(id,organization_id,document_id,version_no,storage_key,content_hash,uploaded_by) VALUES($1,$2,$3,1,$4,$5,$6)',
      [versionId, ORG, documentId, key, hash, people.handler],
    )
    await operator.query(
      `INSERT INTO document_intakes(id,organization_id,principal_user_id,operation,storage_key,original_filename,mime_type,size_bytes,content_hash,status,object_state,expires_at)
      VALUES($1,$2,$3,'create_document',$4,'synthetic.pdf','application/pdf',$6,$5,'open','present',now()+interval '1 hour')`,
      [intakeId, ORG, people.handler, key, hash, sourceBytes(kind).length],
    )
    await operator.query(
      "UPDATE document_intakes SET status='accepted',object_state='attached',accepted_at=now(),accepted_document_id=$2,accepted_version_id=$3 WHERE id=$1",
      [intakeId, documentId, versionId],
    )
    await operator.query(
      "INSERT INTO document_links(organization_id,document_id,linked_entity_type,linked_entity_id,linked_by) VALUES($1,$2,'grievance',$3,$4)",
      [ORG, documentId, CASE, people.handler],
    )
  }
  const within: GuardedWithin = (principal, operation) =>
    as(
      (Object.keys(people) as Who[]).find((w) => people[w] === principal.userId)!,
      (tx) => operation(tx, drizzleExecutor(tx)),
    )
  const party = {
    organizationId: ORG,
    member: actor('member'),
    officer: actor('officer'),
    handler: actor('handler'),
    executives: [actor('president'), actor('vice'), actor('treasurer')] as [
      ReturnType<typeof actor>,
      ReturnType<typeof actor>,
      ReturnType<typeof actor>,
    ],
    classes: [actor('member'), actor('handler'), actor('president')] as [
      ReturnType<typeof actor>,
      ReturnType<typeof actor>,
      ReturnType<typeof actor>,
    ],
  }
  for (const [domain, operation] of [
    ['supervisory', 'issue'],
    ['case_assignment', 'issue'],
    ['case_assignment', 'revoke'],
  ] as const) {
    const { rationale: _, ...template } = DEFAULT_ISSUANCE_TEMPLATES.find(
      (t) => t.domain === domain && t.operation === operation,
    )!
    await adoptGuardedIssuanceRule(within, party, template)
  }
  const grant = {
    id: randomUUID(),
    organizationId: ORG,
    issuerUserId: people.president,
    holderUserId: people.chief,
    kind: 'supervisory' as const,
    powers: ['read', 'assign'],
    scope: { resourceIds: [CASE] },
    sourceInstrument: 'Synthetic packet authority fixture only',
    effectiveAt: new Date(Date.now() - 1000),
    expiresAt: new Date(Date.now() + 3600000),
  }
  const request = await as('president', (tx) =>
    requestIssuanceApproval(drizzleExecutor(tx), deps, {
      ...grant,
      instrumentId: grant.id,
      namedApproverIds: [people.treasurer],
    }),
  )
  await as('treasurer', (tx) =>
    recordApprovalDecision(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      approvalRequestId: request,
      approverUserId: people.treasurer,
      decision: 'approved',
    }),
  )
  await as('president', (tx) =>
    issueMandate(drizzleExecutor(tx), deps, { ...grant, approvalRequestId: request }),
  )
  await as('chief', (tx) =>
    acceptInstrument(drizzleExecutor(tx), {
      organizationId: ORG,
      instrumentType: 'mandate',
      instrumentId: grant.id,
      holderUserId: people.chief,
    }),
  )
  primaryRelationship = await as('chief', (tx) =>
    assignCase(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: CASE,
      assigneeUserId: people.president,
      effectiveAt: grant.effectiveAt,
      expiresAt: grant.expiresAt,
    }),
  )
  recipientRelationship = await as('chief', (tx) =>
    assignCase(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: CASE,
      assigneeUserId: people.recipient,
      relation: 'collaborator',
      permissions: ['read', 'read_internal'],
      effectiveAt: grant.effectiveAt,
      expiresAt: grant.expiresAt,
    }),
  )
  await as('chief', tx => assignCase(drizzleExecutor(tx), deps, {
    organizationId: ORG, issuerUserId: people.chief, caseId: CASE, assigneeUserId: people.vice,
    relation: 'collaborator', permissions: ['read','read_internal'], effectiveAt: grant.effectiveAt, expiresAt: grant.expiresAt,
  }))
  const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5WQAAAAASUVORK5CYII='
  const imageHash = createHash('sha256').update(Buffer.from(imageUrl.split(',')[1], 'base64')).digest('hex')
  for (const who of ['president', 'vice'] as const) {
    const profile = await as(who, async tx => {
      await ensureOwnDirectoryProfile(tx, { ...actor(who), role: roles[who] as UserRole,
        email: `native-actor-${createHash('sha256').update(people[who]).digest('hex').slice(0,24)}@example.test`,
        firstName: 'Synthetic', lastName: who, isSystemAdmin: false })
      return saveUserSignature({ ...actor(who), displayName: 'Synthetic '+who, source: 'typed', imageUrl, imageHash })
    })
    if(who==='president')signatureId=profile.id;else otherSignatureId=profile.id
  }
}, 180000)
afterAll(async () => {
  await runtime?.end({ timeout: 5 })
  await operator?.end()
  await closeNativeCanonicalSessions()
  vi.unstubAllEnvs()
})
const source = async () => {
  const handoff = await as('president', () => recordRepresentation(actor('president'), CASE, 'final_level_handoff', {
    signedOnDay: '2026-11-30', signingDelegationId: '7a1f0c2e-5b3d-4e8f-9a6b-1c2d3e4f5a6b', receivingComponentRef: 'Synthetic component reference; no delivery or institutional adoption',
    packetDocumentRefs: ['Synthetic documentary source only'], summary: 'Synthetic executive documentary handoff evidence',
  }, null))
  return as('president', () => assembleHandoffPacket(actor('president'), CASE, {
    recipientUserId: people.recipient, handoffRecordId: handoff.recordId,
  }))
}
type Packet = Awaited<ReturnType<typeof source>>
const signCommand = (packet: Packet, operationId = randomUUID()) => ({ operationId, packetSha256: packet.manifest.packetSha256,
  signatureId, approveExactPacket: true as const })
const sign = (packet: Packet, command = signCommand(packet)) => as('president', () => attestPacket(actor('president'), CASE, packet.packetId, command))
const receiveCommand = (packet: Packet, attestationRecordId: string, operationId = randomUUID()) => ({ operationId,
  packetSha256: packet.manifest.packetSha256, attestationRecordId, acknowledgeExactPacket: true as const })
const count = async (id: string, kind = 'packet_executive_attestation') => Number((await operator.query(
  "SELECT count(*) n FROM grievance_representation_records WHERE organization_id=$1 AND payload->>'packetId'=$2 AND record_kind=$3",
  [ORG,id,kind])).rows[0].n)
const auditCount = async (id: string) => Number((await operator.query(
  "SELECT count(*) n FROM audit_logs WHERE organization_id=$1 AND details->>'packetId'=$2 AND action LIKE 'grievance_handoff_packet.packet_%'",
  [ORG,id])).rows[0].n)
it('admits the exact bounded receipt companion/guard catalogue and retains denied SYSTEM/raw-auth boundaries', async () => {
  expect(packetReceiptAuthorityViolations((await operator.query(PACKET_RECEIPT_CATALOG_QUERY)).rows)).toEqual([])
  expect(planPhysicalGuards(PACKET_LIFECYCLE_GUARDS, await inspectPhysicalGuards(PACKET_LIFECYCLE_GUARDS,
    async query => (await operator.query(query)).rows)).statements).toEqual([])
  const rows = (await operator.query(`SELECT has_function_privilege('union_eyes_system','public.ue_packet_receipt_authorized(uuid,uuid,uuid,uuid,text,uuid)','EXECUTE') system_receipt,
    has_table_privilege('union_eyes_runtime','user_management.users','SELECT') runtime_auth,
    has_table_privilege('union_eyes_system','grievance_representation_records','INSERT') system_record`)).rows[0]
  expect(rows).toEqual({system_receipt:false,runtime_auth:false,system_record:false})
})
it('constructs the full packet through the actual executive session and signs the exact immutable packet/source using the saved own profile', async () => {
  const packet = await source(), command = signCommand(packet), result = await sign(packet, command)
  const value = verifiedPacketAttestation(result.value)
  expect(value).toMatchObject({ organizationId:ORG, caseKind:'grievance',caseId:CASE,packetId:packet.packetId,
    packetSha256:packet.manifest.packetSha256,signedBy:people.president,recipientUserId:people.recipient,
    signatureId,executiveOffice:'president',operationId:command.operationId })
  expect(value.sourceSha256).toMatch(/^[a-f0-9]{64}$/)
  expect((await as('president',()=>readPacketLifecycle(actor('president'),CASE,packet.packetId))).records)
    .toContainEqual({recordId:result.recordId,kind:'packet_executive_attestation',value})
  expect(await count(packet.packetId)).toBe(1); expect(await auditCount(packet.packetId)).toBe(1)
})
it('replays the same durable operation without another row or audit and rejects a competing operation', async () => {
  const packet=await source(), command=signCommand(packet), first=await sign(packet,command), replay=await sign(packet,command)
  expect(replay).toMatchObject({recordId:first.recordId,replay:true,value:first.value})
  await expect(sign(packet)).rejects.toMatchObject({code:'CONFLICT'})
  expect(await count(packet.packetId)).toBe(1); expect(await auditCount(packet.packetId)).toBe(1)
})
it('rejects foreign tenant, a title without this case authority, another actor profile and recipient self-signing', async () => {
  const packet=await source()
  await expect(as('outsider',()=>attestPacket(actor('outsider'),CASE,packet.packetId,signCommand(packet)))).rejects.toMatchObject({code:'NOT_FOUND'})
  await expect(as('handler',()=>attestPacket(actor('handler'),CASE,packet.packetId,signCommand(packet)))).rejects.toMatchObject({code:'NOT_FOUND'})
  await expect(sign(packet,{...signCommand(packet),signatureId:otherSignatureId})).rejects.toMatchObject({code:'FORBIDDEN'})
  await expect(as('recipient',()=>attestPacket(actor('recipient'),CASE,packet.packetId,signCommand(packet)))).rejects.toMatchObject({code:'FORBIDDEN'})
  expect(await count(packet.packetId)).toBe(0)
})
it('refuses a packet whose relevant case source changed after construction, preserving the original immutable packet', async () => {
  const packet=await source()
  await as('president',async tx=>{
    await tx.execute(sql`UPDATE grievances SET description='Synthetic changed source after packet construction' WHERE organization_id=${ORG}::uuid AND id=${CASE}::uuid`)
    await (await import('@/lib/audit/atomic-audit')).persistAtomicAudit(tx,{organizationId:ORG,userId:people.president,
      action:'grievance.update',resourceType:'grievances',resourceId:CASE,details:{fixture:'Relevant source change'}})
  })
  await expect(sign(packet)).rejects.toMatchObject({code:'CONFLICT'})
  expect(await count(packet.packetId)).toBe(0)
  expect((await operator.query('SELECT packet_sha256,content FROM grievance_handoff_packets WHERE id=$1',[packet.packetId])).rows[0])
    .toMatchObject({packet_sha256:packet.manifest.packetSha256,content:{caseRecord:{description:'Internal controlled description'}}})
  await as('president',async tx=>{
    await tx.execute(sql`UPDATE grievances SET description='Internal controlled description' WHERE organization_id=${ORG}::uuid AND id=${CASE}::uuid`)
    await (await import('@/lib/audit/atomic-audit')).persistAtomicAudit(tx,{organizationId:ORG,userId:people.president,
      action:'grievance.update',resourceType:'grievances',resourceId:CASE,details:{fixture:'Restore synthetic case field'}})
  })
})
it('rolls signature and mandatory audit back together after an actual post-write audit failure, then safely retries the same operation', async () => {
  const packet=await source(), command=signCommand(packet)
  state.failAudit=true
  try{await expect(sign(packet,command)).rejects.toThrow('Controlled packet audit settlement failure')}
  finally{state.failAudit=false}
  expect(await count(packet.packetId)).toBe(0);expect(await auditCount(packet.packetId)).toBe(0)
  await sign(packet,command);expect(await count(packet.packetId)).toBe(1)
})
it('requires the named recipient’s actual post-sign download instead of arbitrary staff acknowledgement or invented audit IDs', async () => {
  const packet=await source(), signed=await sign(packet)
  await expect(as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,receiveCommand(packet,signed.recordId)))).rejects.toMatchObject({code:'FORBIDDEN'})
  await expect(as('vice',()=>acknowledgePacket(actor('vice'),CASE,packet.packetId,receiveCommand(packet,signed.recordId)))).rejects.toMatchObject({code:'FORBIDDEN'})
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(0)
})
it('does not count an unsigned pre-attestation archive as receipt evidence',async()=>{
  const packet=await source(),archive=await as('recipient',()=>downloadHandoffArchive(actor('recipient'),CASE,packet.packetId))
  const zip=await JSZip.loadAsync(archive.bytes,{checkCRC32:true}),pack=JSON.parse(await zip.file('evidence-pack.json')!.async('string'))
  expect(pack.caseRecord).not.toHaveProperty('packetLifecycle')
  const signed=await sign(packet)
  await expect(as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,receiveCommand(packet,signed.recordId))))
    .rejects.toMatchObject({code:'FORBIDDEN'})
  expect((await as('recipient',()=>readPacketLifecycle(actor('recipient'),CASE,packet.packetId))).permissions.canAcknowledge).toBe(false)
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(0)
})
const hasCause=(marker:string)=>(error:unknown)=>{let value=error as {message?:string;cause?:unknown}|undefined;for(let n=0;value&&n<10;n++,value=value.cause as typeof value)if(value.message?.includes(marker))return true;return false}
it('refuses counterfeit generic audit evidence without producing an application-signed receipt',async()=>{
  const packet=await source(),signed=await sign(packet),before=state.reads,downloadAuditId=randomUUID(),downloadNonce=randomUUID()
  const evidence={purpose:'ue-packet-download-evidence/1',organizationId:ORG,caseKind:'grievance',caseId:CASE,packetId:packet.packetId,
    packetSha256:packet.manifest.packetSha256,recipientUserId:people.recipient,handoffRecordId:signed.value.handoffRecordId,
    attestationRecordId:signed.recordId,attestationSeal:signed.value.seal,sourceSha256:signed.value.sourceSha256,
    downloadedBy:people.recipient,downloadAuditId,downloadNonce,archiveSha256:'f'.repeat(64),verifiedAt:new Date().toISOString(),seal:'0'.repeat(64)}
  const counterfeitDetails={sourcePacketSha256:packet.manifest.packetSha256,recipientUserId:people.recipient,attestationRecordId:signed.recordId,
    attestationSeal:signed.value.seal,sourceSha256:signed.value.sourceSha256,downloadNonce,archiveSha256:evidence.archiveSha256}
  // An unchained generic row is refused by the database itself; the forgery below uses the generic chained writer instead.
  await expect(as('recipient',tx=>tx.execute(sql`INSERT INTO audit_logs(id,audit_id,organization_id,user_id,action,resource_type,resource_id,details)
    VALUES(${randomUUID()}::uuid,${randomUUID()}::uuid,${ORG}::uuid,${people.recipient},'grievance_handoff_packet.download',
      'grievance_handoff_packets',${packet.packetId},${JSON.stringify(counterfeitDetails)}::jsonb)`))).rejects.toSatisfy(hasCause('AUDIT_CHAIN_PREDECESSOR_REQUIRED'))
  await as('recipient',async tx=>{
    // Same restricted LOGIN and generic audit privilege; no archive producer or signing secret used.
    await (await import('@/lib/audit/canonical-audit-chain')).appendCanonicalAuditLog(tx,{organizationId:ORG,userId:people.recipient,
      action:'grievance_handoff_packet.download',resourceType:'grievance_handoff_packets',resourceId:packet.packetId,details:counterfeitDetails},
      {recordId:downloadAuditId})
    await (await import('@/lib/audit/atomic-audit')).persistAtomicAudit(tx,{organizationId:ORG,userId:people.recipient,
      action:'grievance_handoff_packet.download_proof',resourceType:'grievance_handoff_packets',resourceId:packet.packetId,
      details:{downloadAuditId,evidence}})
  })
  expect(state.reads).toBe(before)
  expect((await as('recipient',()=>readPacketLifecycle(actor('recipient'),CASE,packet.packetId))).permissions.canAcknowledge).toBe(false)
  await expect(as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,receiveCommand(packet,signed.recordId))))
    .rejects.toMatchObject({code:'FORBIDDEN'})
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(0)
})
it('downloads actual admitted bytes through ClamAV and the unchanged archive service, then records only the exact named recipient receipt', async () => {
  const packet=await source(), signed=await sign(packet), before=state.reads
  const archive=await as('recipient',()=>downloadHandoffArchive(actor('recipient'),CASE,packet.packetId))
  expect(state.reads).toBeGreaterThan(before)
  const zip=await JSZip.loadAsync(archive.bytes,{checkCRC32:true}), evidence=JSON.parse(await zip.file('evidence-pack.json')!.async('string'))
  expect(verifySeal(evidence)).toBe(true)
  expect(evidence.caseRecord).toMatchObject({packetId:packet.packetId,sourcePacketSha256:packet.manifest.packetSha256,recipientUserId:people.recipient})
  expect(evidence.caseRecord.packetLifecycle.attestation).toMatchObject({recordId:signed.recordId,value:signed.value})
  expect(evidence.caseRecord.signatureDisclosure.executiveSignature).toBe('authenticated_app_attestation_not_certificate_signature')
  const cmd=receiveCommand(packet,signed.recordId)
  const result=await as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,cmd))
  expect(verifiedPacketReceipt(result.value)).toMatchObject({receivedBy:people.recipient,recipientUserId:people.recipient,
    packetId:packet.packetId,packetSha256:packet.manifest.packetSha256,attestationRecordId:signed.recordId,archiveSha256:archive.sha256})
  const actual=(await operator.query('SELECT user_id,action,resource_id::text,details FROM audit_logs WHERE id=$1',[result.value.downloadAuditId])).rows[0]
  expect(actual).toMatchObject({user_id:people.recipient,action:'grievance_handoff_packet.download',resource_id:packet.packetId,
    details:{archiveSha256:archive.sha256,sourcePacketSha256:packet.manifest.packetSha256}})
  expect((await as('recipient',()=>readPacketLifecycle(actor('recipient'),CASE,packet.packetId))).records)
    .toContainEqual({recordId:result.recordId,kind:'packet_recipient_receipt',value:result.value})
  const replay=await as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,cmd))
  expect(replay).toMatchObject({recordId:result.recordId,replay:true})
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(1)
  const receivedArchive=await as('recipient',()=>downloadHandoffArchive(actor('recipient'),CASE,packet.packetId))
  const receivedZip=await JSZip.loadAsync(receivedArchive.bytes,{checkCRC32:true})
  const receivedPack=JSON.parse(await receivedZip.file('evidence-pack.json')!.async('string'))
  expect(receivedPack.caseRecord.packetLifecycle.receipt).toMatchObject({recordId:result.recordId,value:result.value})
  expect(receivedPack.caseRecord.signatureDisclosure.recipientDelivery).toBe('not_asserted')
})
it('does not turn a failed/corrupt byte download into receipt evidence', async()=>{
  const packet=await source(),signed=await sign(packet);state.corrupt=true
  try{await expect(as('recipient',()=>downloadHandoffArchive(actor('recipient'),CASE,packet.packetId))).rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'})}
  finally{state.corrupt=false}
  await expect(as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,receiveCommand(packet,signed.recordId)))).rejects.toMatchObject({code:'FORBIDDEN'})
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(0)
})
it('rolls recipient receipt and audit back together, retains actual download evidence and retries the same receipt operation', async()=>{
  const packet=await source(),signed=await sign(packet)
  await as('recipient',()=>downloadHandoffArchive(actor('recipient'),CASE,packet.packetId))
  const command=receiveCommand(packet,signed.recordId)
  state.failAudit=true
  try{await expect(as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,command))).rejects.toThrow('Controlled packet audit settlement failure')}
  finally{state.failAudit=false}
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(0)
  const receipt=await as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,command))
  expect(receipt.replay).toBe(false)
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(1)
})
const two = async<T>(fn:(binding:Parameters<typeof installNativeBusinessContext>[1])=>Promise<T>)=>{
  let ready!:()=>void,arrived=0;const both=new Promise<void>(resolve=>{ready=resolve})
  return Promise.all([0,1].map(()=>withNativeCanonicalActor(people.president,ORG,async binding=>{
    if(++arrived===2)ready();await Promise.race([both,delay(10000,undefined,{ref:false}).then(()=>{throw new Error('Native pre-bound session rendezvous timed out')})]);return fn(binding)
  })))
}
const bound=async<T>(binding:Parameters<typeof installNativeBusinessContext>[1],fn:()=>Promise<T>)=>drizzle(runtime).transaction(async transaction=>{
  const tx=transaction as unknown as RLSTx;await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`)
  await installNativeBusinessContext(s=>tx.execute(s),binding)
  return withCanonicalTenantScope(tx,binding,fn)
})
it('serializes two genuine pre-bound concurrent sessions into one immutable operation and one audit',async()=>{
  const packet=await source(),command=signCommand(packet)
  const result=await two(binding=>bound(binding,()=>attestPacket(actor('president'),CASE,packet.packetId,command)))
  expect(result[0].recordId).toBe(result[1].recordId);expect(result.map(r=>r.replay).sort()).toEqual([false,true])
  expect(await count(packet.packetId)).toBe(1);expect(await auditCount(packet.packetId)).toBe(1)
})
it('allows only one of two concurrent different operations on one exact packet',async()=>{
  const packet=await source()
  const result=await two(binding=>bound(binding,()=>attestPacket(actor('president'),CASE,packet.packetId,signCommand(packet)))
    .then(value=>({value,error:null}),error=>({value:null,error})))
  expect(result.filter(r=>r.value)).toHaveLength(1);expect(result.find(r=>r.error)?.error).toMatchObject({code:'CONFLICT'})
  expect(await count(packet.packetId)).toBe(1);expect(await auditCount(packet.packetId)).toBe(1)
})
it('preserves old documentary handoffs and actual signature/receipt rows as immutable evidence',async()=>{
  const row=(await operator.query("SELECT id FROM grievance_representation_records WHERE record_kind='packet_executive_attestation' AND organization_id=$1 LIMIT 1",[ORG])).rows[0]
  await expect(as('president',tx=>tx.execute(sql`UPDATE grievance_representation_records SET payload='{}'::jsonb WHERE id=${row.id}::uuid`))).rejects.toThrow()
  await expect(as('president',tx=>tx.execute(sql`DELETE FROM grievance_representation_records WHERE id=${row.id}::uuid`))).rejects.toThrow()
  expect((await operator.query("SELECT count(*)::int n FROM grievance_representation_records WHERE organization_id=$1 AND record_kind='final_level_handoff'",[ORG])).rows[0].n).toBeGreaterThan(0)
})
it('denies new receipts after actual governed recipient revocation without erasing prior signed/downloaded history',async()=>{
  const packet=await source(),signed=await sign(packet)
  await as('recipient',()=>downloadHandoffArchive(actor('recipient'),CASE,packet.packetId))
  await as('chief',tx=>revokeCaseAssignment(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,relationshipId:recipientRelationship}))
  await expect(as('recipient',()=>acknowledgePacket(actor('recipient'),CASE,packet.packetId,receiveCommand(packet,signed.recordId)))).rejects.toMatchObject({code:'NOT_FOUND'})
  expect(await count(packet.packetId)).toBe(1);expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(0)
  recipientRelationship=await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,
    assigneeUserId:people.recipient,relation:'collaborator',permissions:['read','read_internal'],effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+3600000)}))
})
// These writers deliberately do NOT call the app lifecycle service or lockAuthorityReadSet.
// The actual restricted session, source-owned BEFORE/deferred triggers and real canonical audit must suffice.
async function rawAttestationIn(tx:RLSTx,packet:Packet){
  const marker=(await drizzleExecutor(tx).query<{marker:string|null}>("SELECT nullif(current_setting('ue.authority_read_tx',true),'') marker")).rows[0].marker
  expect(marker).toBeNull()
  const stored=(await operator.query('SELECT content,manifest FROM grievance_handoff_packets WHERE id=$1',[packet.packetId])).rows[0]
  const m=stored.manifest
  const sourceSha256=sha256Of({content:stored.content,contentPolicy:m.contentPolicy,recipientPermissions:m.recipientPermissions,
    documentClassPolicy:m.documentClassPolicy,documents:m.documents,sections:m.sections})
  const profile=(await drizzleExecutor(tx).query<{image_hash:string;display_name:string;display_title:string|null}>(
    'SELECT image_hash,display_name,display_title FROM user_signatures WHERE organization_id=$1 AND id=$2 AND user_id=$3',[ORG,signatureId,people.president])).rows[0]
  const at=(await drizzleExecutor(tx).query<{at:string}>("SELECT date_trunc('milliseconds',transaction_timestamp())::text at")).rows[0].at
  const value=sealPacketAttestation({purpose:'ue-packet-executive-attestation/1',organizationId:ORG,caseKind:'grievance',caseId:CASE,
    packetId:packet.packetId,packetSha256:packet.manifest.packetSha256,recipientUserId:people.recipient,handoffRecordId:m.handoffRecordId,
    operationId:randomUUID(),sourceSha256,signedBy:people.president,executiveOffice:'president',signedAt:new Date(at).toISOString(),signatureId,
    imageHash:profile.image_hash,displayName:profile.display_name,displayTitle:profile.display_title})
  return rawLifecycleInsert(tx,packet,'packet_executive_attestation',value.handoffRecordId,people.president,'president',value)
}
async function rawReceiptIn(tx:RLSTx,packet:Packet,signed:Awaited<ReturnType<typeof sign>>){
  expect((await drizzleExecutor(tx).query<{marker:string|null}>("SELECT nullif(current_setting('ue.authority_read_tx',true),'') marker")).rows[0].marker).toBeNull()
  const row=(await drizzleExecutor(tx).query<{evidence:unknown}>(`SELECT details->'evidence' evidence FROM audit_logs
    WHERE organization_id=$1 AND user_id=$2 AND resource_id::text=$3 AND action='grievance_handoff_packet.download_proof'
      AND details->'evidence'->>'attestationRecordId'=$4 ORDER BY created_at DESC,id DESC LIMIT 1`,
    [ORG,people.recipient,packet.packetId,signed.recordId])).rows[0]
  const proof=verifiedPacketDownloadEvidence(row.evidence)
  const at=(await drizzleExecutor(tx).query<{at:string}>("SELECT date_trunc('milliseconds',transaction_timestamp())::text at")).rows[0].at
  const value=sealPacketReceipt({purpose:'ue-packet-recipient-receipt/1',organizationId:ORG,caseKind:'grievance',caseId:CASE,
    packetId:packet.packetId,packetSha256:packet.manifest.packetSha256,recipientUserId:people.recipient,handoffRecordId:signed.value.handoffRecordId,
    operationId:randomUUID(),attestationRecordId:signed.recordId,attestationSeal:signed.value.seal,receivedBy:people.recipient,
    receivedAt:new Date(at).toISOString(),downloadAuditId:proof.downloadAuditId,archiveSha256:proof.archiveSha256,downloadEvidence:proof})
  return rawLifecycleInsert(tx,packet,'packet_recipient_receipt',signed.recordId,people.recipient,null,value)
}
async function rawLifecycleInsert<T extends ReturnType<typeof sealPacketAttestation>|ReturnType<typeof sealPacketReceipt>>(tx:RLSTx,packet:Packet,
  kind:string,parent:string,userId:string,office:string|null,value:T){
  const recordId=randomUUID(),at='signedAt' in value?value.signedAt:value.receivedAt
  await tx.execute(sql`INSERT INTO grievance_representation_records(id,organization_id,case_kind,grievance_id,parent_record_id,
    record_kind,recorded_by,recorded_at,actor_office,payload) VALUES(${recordId}::uuid,${ORG}::uuid,'grievance',${CASE}::uuid,
    ${parent}::uuid,${kind},${userId},${at}::timestamptz,${office},${JSON.stringify(value)}::jsonb)`)
  await (await import('@/lib/audit/atomic-audit')).persistAtomicAudit(tx,{organizationId:ORG,userId,action:'grievance_handoff_packet.'+kind,
    resourceType:'grievance_representation_records',resourceId:recordId,details:{operationId:value.operationId,packetId:packet.packetId,
      packetSha256:packet.manifest.packetSha256,seal:value.seal,recipientUserId:value.recipientUserId}})
  return {recordId,value}
}
const failureMessages=(error:unknown)=>{let text='',cause=error as {message?:string;cause?:unknown}|null;for(let n=0;cause&&n<8;n++,cause=cause.cause as typeof cause)text+=' '+cause.message;return text}
it('raw receipt INSERT serializes genuine revocation at audit settlement and denies an insert after revocation wins',async()=>{
  const packet=await source(),signed=await sign(packet)
  await as('recipient',()=>downloadHandoffArchive(actor('recipient'),CASE,packet.packetId))
  let entered!:()=>void,release!:()=>void;const atAudit=new Promise<void>(resolve=>{entered=resolve})
  state.gateAction='grievance_handoff_packet.packet_recipient_receipt';state.waitAfterDownloadAudit=new Promise<void>(resolve=>{release=resolve});state.onDownloadAudited=entered
  const raw=as('recipient',tx=>rawReceiptIn(tx,packet,signed)).then(value=>({value,error:null}),error=>({value:null,error}))
  let revoked=false;let revoke:Promise<{value:unknown;error:unknown}>|undefined
  let writerReady!:(pid:number)=>void;const writerStarted=new Promise<number>(resolve=>{writerReady=resolve})
  try{
    await Promise.race([atAudit,raw.then(outcome=>{throw new Error('Raw receipt did not reach audit gate',{cause:outcome.error})})])
    revoke=as('chief',async tx=>{
      const pid=(await drizzleExecutor(tx).query<{pid:number}>('SELECT pg_backend_pid() pid')).rows[0].pid
      writerReady(pid)
      return revokeCaseAssignment(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,relationshipId:recipientRelationship})
    }).then(value=>{revoked=true;return{value,error:null}},error=>{revoked=true;return{value:null,error}})
    const pid=await Promise.race([writerStarted,revoke.then(result=>{throw new Error('Revocation did not enter its native transaction',{cause:result.error})})])
    let waiting=false
    for(let attempt=0;attempt<40;attempt++){
      waiting=(await operator.query("SELECT EXISTS(SELECT FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted) waiting",[pid])).rows[0].waiting
      if(waiting)break
      await delay(25)
    }
    expect(waiting).toBe(true);expect(revoked).toBe(false)
    release();expect((await raw).error).toBeNull();expect((await revoke).error).toBeNull()
  }finally{release();await raw;await revoke;state.waitAfterDownloadAudit=null;state.onDownloadAudited=null;state.gateAction='grievance_handoff_packet.packet_executive_attestation'}
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(1)
  await expect(as('recipient',tx=>rawReceiptIn(tx,packet,signed))).rejects.toThrow()
  recipientRelationship=await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,
    assigneeUserId:people.recipient,relation:'collaborator',permissions:['read','read_internal'],effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+3600000)}))
})
it('raw runtime receipt INSERT loses authority at audit settlement when its genuine recipient relationship expires',async()=>{
  await as('chief',tx=>revokeCaseAssignment(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,relationshipId:recipientRelationship}))
  recipientRelationship=await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,
    assigneeUserId:people.recipient,relation:'collaborator',permissions:['read','read_internal'],effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+8000)}))
  const packet=await source(),signed=await sign(packet)
  await as('recipient',()=>downloadHandoffArchive(actor('recipient'),CASE,packet.packetId))
  let entered!:()=>void,release!:()=>void;const atAudit=new Promise<void>(resolve=>{entered=resolve})
  state.gateAction='grievance_handoff_packet.packet_recipient_receipt';state.waitAfterDownloadAudit=new Promise<void>(resolve=>{release=resolve});state.onDownloadAudited=entered
  const pending=as('recipient',tx=>rawReceiptIn(tx,packet,signed))
    .then(value=>({value,error:null}),error=>({value:null,error}))
  try{await Promise.race([atAudit,pending.then(outcome=>{throw new Error('Receipt did not reach the audit gate',{cause:outcome.error})})]);await delay(8300);release();expect(failureMessages((await pending).error)).toContain('PACKET_RECEIPT_AUTHORITY_EXPIRED_AT_COMMIT')}
  finally{release();await pending;state.waitAfterDownloadAudit=null;state.onDownloadAudited=null;state.gateAction='grievance_handoff_packet.packet_executive_attestation'}
  expect(await count(packet.packetId,'packet_recipient_receipt')).toBe(0)
  await as('chief',tx=>revokeCaseAssignment(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,relationshipId:recipientRelationship}))
  recipientRelationship=await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,
    assigneeUserId:people.recipient,relation:'collaborator',permissions:['read','read_internal'],effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+3600000)}))
})
it('raw runtime attestation INSERT and audit roll back when the genuine 30-second session expires before deferred validation',async()=>{
  const packet=await source();let entered!:()=>void,release!:()=>void
  const atAudit=new Promise<void>(resolve=>{entered=resolve});state.waitAfterDownloadAudit=new Promise<void>(resolve=>{release=resolve});state.onDownloadAudited=entered
  const pending=as('president',tx=>rawAttestationIn(tx,packet)).then(value=>({value,error:null}),error=>({value:null,error}))
  try{await Promise.race([atAudit,pending.then(outcome=>{throw new Error('Attestation did not reach the session expiry audit gate',{cause:outcome.error})})]);await delay(31000);release();expect(failureMessages((await pending).error)).toContain('PACKET_SIGNING_AUTHORITY_EXPIRED_AT_COMMIT')}
  finally{release();await pending;state.waitAfterDownloadAudit=null;state.onDownloadAudited=null}
  expect(await count(packet.packetId)).toBe(0);expect(await auditCount(packet.packetId)).toBe(0)
})
it('rolls back an attestation when genuine case authority expires while mandatory audit settlement waits',async()=>{
  await as('chief',tx=>revokeCaseAssignment(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,relationshipId:primaryRelationship}))
  primaryRelationship=await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,
    assigneeUserId:people.president,effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+5000)}))
  const packet=await source();let entered!:()=>void,release!:()=>void
  const atAudit=new Promise<void>(resolve=>{entered=resolve});state.waitAfterDownloadAudit=new Promise<void>(resolve=>{release=resolve});state.onDownloadAudited=entered
  const pending=sign(packet).then(value=>({value,error:null}),error=>({value:null,error}))
  try{
    await Promise.race([atAudit,pending.then(outcome=>{throw new Error('Attestation did not reach the controlled audit gate',{cause:outcome.error})})])
    await delay(5200);release();expect((await pending).error).not.toBeNull()
  }
  finally{release();await pending;state.waitAfterDownloadAudit=null;state.onDownloadAudited=null}
  expect(await count(packet.packetId)).toBe(0);expect(await auditCount(packet.packetId)).toBe(0)
})
