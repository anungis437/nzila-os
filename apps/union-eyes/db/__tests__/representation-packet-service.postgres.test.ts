/** Actual restricted-login packet service proof on an owned canonical upgrade clone.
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
      if (args[1].action === 'grievance_handoff_packet.download' && state.waitAfterDownloadAudit) {
        state.onDownloadAudited?.(); await state.waitAfterDownloadAudit
      }
      if (state.failAudit && ['grievance_handoff_packet.assemble', 'grievance_handoff_packet.download'].includes(args[1].action))
        throw new Error('Controlled packet audit settlement failure')
    },
  }
})
import { downloadHandoffArchive, receivedHandoffArchives } from '@/lib/representation-workflows/handoff-archive'
import { verifySeal } from '@/lib/evidence-export'
import {
  assembleHandoffPacket,
  listHandoffPackets,
} from '@/lib/representation-workflows/handoff-packet'
import {
  addGroupParticipant,
  readGroupParticipants,
  recordRepresentation,
  readRepresentationRecords,
} from '@/lib/representation-workflows/service'
import { drizzleExecutor, decideCase } from '@/lib/authority/store/route-adapter'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import {
  adoptGuardedIssuanceRule,
  type GuardedWithin,
} from '@/scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import { DEFAULT_ISSUANCE_TEMPLATES } from '@/lib/authority/issuance'
import {
  requestIssuanceApproval,
  issueMandate,
  acceptInstrument,
  assignCase,
  revokeCaseAssignment,
} from '@/lib/authority/store/lifecycle'
import { recordApprovalDecision, insertRecusal } from '@/lib/authority/store/mutations'
const ORG = randomUUID(),
  FOREIGN = randomUUID(),
  CASE = randomUUID()
const sourceBytes = (kind: string) => Buffer.from(`Synthetic clean actual ${kind} document bytes`)
const sourceHash = (kind: string) => createHash('sha256').update(sourceBytes(kind)).digest('hex')
const documentIds = { working: randomUUID(), medical: randomUUID(), privileged: randomUUID() }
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
let operator: pg.Client, runtime: ReturnType<typeof postgres>, recipientRelationship: string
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
  for (const kind of ['working', 'medical', 'privileged'] as const) {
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
        kind === 'medical',
        kind === 'privileged',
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
  await as('chief', (tx) =>
    assignCase(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: CASE,
      assigneeUserId: people.handler,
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
}, 180000)
afterAll(async () => {
  await runtime?.end({ timeout: 5 })
  await operator?.end()
  await closeNativeCanonicalSessions()
})
const assemble = (recipient: Who, who: Who = 'handler') =>
  as(who, () =>
    assembleHandoffPacket(actor(who), CASE, {
      recipientUserId: people[recipient],
      handoffRecordId: null,
    }),
  )
it('reproduces the actual principal mismatch, then assembles with real actor authority and distinct recipient eligibility', async () => {
  expect(
    await as('handler', (tx) =>
      decideCase(tx, { ...actor('recipient'), caseId: CASE, action: 'case:read' }),
    ),
  ).toMatchObject({
    effect: 'deny',
    reasons: expect.arrayContaining([expect.objectContaining({ code: 'PRINCIPAL_MISMATCH' })]),
  })
  const result = await assemble('recipient')
  expect(result.manifest.contentPolicy.mode).toBe('internal')
  expect(result.manifest.recipientPermissions.canReadInternal).toBe(true)
  expect(
    (
      await operator.query('SELECT content FROM grievance_handoff_packets WHERE id=$1', [
        result.packetId,
      ])
    ).rows[0].content.caseRecord.description,
  ).toBe('Internal controlled description')
  expect(
    (
      await operator.query(
        "SELECT id FROM audit_logs WHERE resource_id=$1 AND action='grievance_handoff_packet.assemble'",
        [result.packetId],
      )
    ).rows,
  ).toHaveLength(1)
})
it('uses actual admitted version identity and withholds medical/privileged metadata for the actual recipient', async () => {
  const { packetId, manifest } = await assemble('recipient')
  expect(manifest.documents.included).toEqual([
    expect.objectContaining({
      documentId: documentIds.working,
      contentSha256: sourceHash('working'),
      versionNo: 1,
      admission: 'accepted_intake',
    }),
  ])
  expect(manifest.documents.withheld).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        documentId: documentIds.medical,
        class: 'third_party_restricted',
        reason: 'recipient_lacks_class_authority',
      }),
      expect.objectContaining({
        documentId: documentIds.privileged,
        class: 'privileged',
        reason: 'privileged_requires_kernel_authority',
      }),
    ]),
  )
  const stored = JSON.stringify(
    (
      await operator.query('SELECT manifest,content FROM grievance_handoff_packets WHERE id=$1', [
        packetId,
      ])
    ).rows[0],
  )
  for (const secret of [
    'Synthetic medical',
    'Synthetic privileged',
    sourceHash('medical'),
    sourceHash('privileged'),
    'f'.repeat(64),
  ])
    expect(stored).not.toContain(secret)
})
it('preserves read-only recipient admission with explicitly limited internal content', async () => {
  const result = await assemble('member')
  expect(result.manifest.contentPolicy).toMatchObject({
    mode: 'limited',
    purpose: 'recipient_snapshot',
    artifact: 'admitted_document_reference_manifest',
  })
  const content = (
    await operator.query('SELECT content FROM grievance_handoff_packets WHERE id=$1', [
      result.packetId,
    ])
  ).rows[0].content
  expect(content.caseRecord).not.toHaveProperty('description')
  expect(content.timeline).toEqual([])
  expect(content.deadlines).toEqual([])
  expect(content.representationRecords).toEqual([])
})
it('refuses foreign recipient, forged assembler identity and title-only assembler without new packets', async () => {
  const before = (await operator.query('SELECT count(*)::int n FROM grievance_handoff_packets'))
    .rows[0].n
  await expect(assemble('outsider')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(
    as('handler', () =>
      assembleHandoffPacket(actor('chief'), CASE, {
        recipientUserId: people.member,
        handoffRecordId: null,
      }),
    ),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(assemble('recipient', 'president')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(
    (await operator.query('SELECT count(*)::int n FROM grievance_handoff_packets')).rows[0].n,
  ).toBe(before)
})
it('couples the real packet insert to actual audit rollback', async () => {
  const before = (await operator.query('SELECT count(*)::int n FROM grievance_handoff_packets'))
    .rows[0].n
  state.failAudit = true
  try {
    await expect(assemble('recipient')).rejects.toThrow(
      'Controlled packet audit settlement failure',
    )
  } finally {
    state.failAudit = false
  }
  expect(
    (await operator.query('SELECT count(*)::int n FROM grievance_handoff_packets')).rows[0].n,
  ).toBe(before)
})
it('holds actual recipient standing through packet settlement and serializes a concurrent membership revocation', async () => {
  let admit: () => void = () => {},
    release: () => void = () => {}
  const admitted = new Promise<void>((resolve) => {
      admit = resolve
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
  const writer = new pg.Client({ connectionString: process.env.UE_AUTHORITY_COMBINED_URL })
  await writer.connect()
  let assemblyPid = 0,
    writeDone = false
  const assembly = as('handler', async (tx) => {
    const [{ pid }] = await tx.execute(sql`SELECT pg_backend_pid() pid`)
    assemblyPid = Number(pid)
    const packet = await assembleHandoffPacket(actor('handler'), CASE, {
      recipientUserId: people.recipient,
      handoffRecordId: null,
    })
    const [{ current_actor }] = await tx.execute(
      sql`SELECT current_setting('app.current_user_id') current_actor`,
    )
    expect(current_actor).toBe(people.handler)
    admit()
    await gate
    return packet
  })
  let write: Promise<unknown> | undefined
  try {
    await Promise.race([
      admitted,
      assembly.then(() => {
        throw new Error('Packet finished without settlement gate')
      }),
    ])
    const writerPid = Number((await writer.query('SELECT pg_backend_pid() pid')).rows[0].pid)
    write = writer
      .query(
        'UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',
        [ORG, people.recipient],
      )
      .then((result) => {
        writeDone = true
        return result
      })
    let blockers: number[] = []
    for (let n = 0; n < 100; n++) {
      blockers = (await operator.query('SELECT pg_blocking_pids($1) blockers', [writerPid])).rows[0]
        .blockers
      if (blockers.includes(assemblyPid)) break
      await delay(20)
    }
    expect(blockers).toContain(assemblyPid)
    expect(writeDone).toBe(false)
    release()
    await assembly
    await write
    await expect(assemble('recipient')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  } finally {
    release()
    await Promise.allSettled([assembly, ...(write ? [write] : [])])
    await writer.end()
    await operator.query(
      'UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',
      [ORG, people.recipient],
    )
  }
})

it('rechecks recipient canonical membership, not an old receipt or roster label', async () => {
  await operator.query(
    'UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',
    [ORG, people.recipient],
  )
  try {
    await expect(assemble('recipient')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  } finally {
    await operator.query(
      'UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',
      [ORG, people.recipient],
    )
  }
})
it('refuses a revoked assignment even for the prior authorized recipient', async () => {
  await as('chief', (tx) =>
    revokeCaseAssignment(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: CASE,
      relationshipId: recipientRelationship,
    }),
  )
  await expect(assemble('recipient')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  recipientRelationship = await as('chief', (tx) =>
    assignCase(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: CASE,
      assigneeUserId: people.recipient,
      relation: 'collaborator',
      permissions: ['read', 'read_internal'],
      effectiveAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() + 3600000),
    }),
  )
})
it('downloads actual clean document bytes for the real recipient and assembler with a sealed recipient-filtered snapshot', async () => {
  const packet = await assemble('recipient')
  for (const who of ['recipient', 'handler'] as const) {
    const result = await as(who, () => downloadHandoffArchive(actor(who), CASE, packet.packetId))
    const zip = await JSZip.loadAsync(result.bytes, { checkCRC32: true })
    const document = packet.manifest.documents.included[0]
    expect(await zip.file(`documents/${document.documentId}/${document.versionId}.bin`)!.async('nodebuffer')).toEqual(sourceBytes('working'))
    const pack = JSON.parse(await zip.file('evidence-pack.json')!.async('string'))
    expect(verifySeal(pack)).toBe(true)
    expect(pack.exportedBy).toBe(people[who])
    expect(pack.caseRecord.recipientUserId).toBe(people.recipient)
    expect(pack.caseRecord.files).toHaveLength(1)
    expect(JSON.stringify(pack)).not.toContain('Synthetic medical')
    expect(pack.caseRecord.signatureDisclosure.recipientDelivery).toBe('not_asserted')
    expect((await operator.query("SELECT details FROM audit_logs WHERE resource_id=$1 AND action='grievance_handoff_packet.download' AND user_id=$2", [packet.packetId, people[who]])).rows)
      .toEqual([expect.objectContaining({ details: expect.objectContaining({ archiveSha256: result.sha256, sourcePacketSha256: packet.manifest.packetSha256 }) })])
  }
})
it('allows the actual named read-only member to download only their limited snapshot without internal content', async () => {
  const packet = await assemble('member')
  const otherPacket = await assemble('recipient')
  const discovery = await as('member', () => receivedHandoffArchives(actor('member'), CASE))
  expect(discovery).toMatchObject({ organizationId: ORG, grievanceId: CASE, recipientUserId: people.member })
  expect(discovery.packets.map(value => value.id)).toContain(packet.packetId)
  expect(discovery.packets.map(value => value.id)).not.toContain(otherPacket.packetId)
  expect(JSON.stringify(discovery)).not.toContain(documentIds.medical)
  expect(discovery.packets.every(value => value.content_mode === 'limited')).toBe(true)
  const result = await as('member', () => downloadHandoffArchive(actor('member'), CASE, packet.packetId))
  const zip = await JSZip.loadAsync(result.bytes), pack = JSON.parse(await zip.file('evidence-pack.json')!.async('string'))
  expect(pack.caseRecord.contentMode).toBe('limited')
  expect(pack.caseRecord.snapshot.caseRecord).not.toHaveProperty('description')
  expect(pack.caseRecord.snapshot.timeline).toEqual([])
  expect(pack.caseRecord.snapshot.representationRecords).toEqual([])
  expect(JSON.stringify(pack)).not.toContain('Internal controlled description')
})
it('refuses changed source bytes and mandatory download audit failure without returning an archive or committing access', async () => {
  const packet = await assemble('recipient')
  const count = async () => Number((await operator.query("SELECT count(*) n FROM audit_logs WHERE resource_id=$1 AND action='grievance_handoff_packet.download'", [packet.packetId])).rows[0].n)
  state.corrupt = true
  try { await expect(as('recipient', () => downloadHandoffArchive(actor('recipient'), CASE, packet.packetId))).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' }) }
  finally { state.corrupt = false }
  expect(await count()).toBe(0)
  state.failAudit = true
  try { await expect(as('recipient', () => downloadHandoffArchive(actor('recipient'), CASE, packet.packetId))).rejects.toThrow('audit settlement failure') }
  finally { state.failAudit = false }
  expect(await count()).toBe(0)
})
it('refuses a stale recipient after canonical membership revocation and blocks the assembler from exporting on their behalf', async () => {
  const packet = await assemble('recipient'), before = state.reads
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2', [ORG, people.recipient])
  try {
    await expect(as('recipient', () => downloadHandoffArchive(actor('recipient'), CASE, packet.packetId))).rejects.toMatchObject({ code: 'MEMBERSHIP_REQUIRED' })
    await expect(as('handler', () => downloadHandoffArchive(actor('handler'), CASE, packet.packetId))).rejects.toMatchObject({ code: 'FORBIDDEN' })
  } finally { await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2', [ORG, people.recipient]) }
  expect(state.reads).toBe(before)
})
it('refuses unrelated and forged actors, wrong case and foreign packet references before storage reads', async () => {
  const packet = await assemble('recipient'), before = state.reads
  await expect(as('member', () => downloadHandoffArchive(actor('member'), CASE, packet.packetId))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(as('handler', () => downloadHandoffArchive(actor('recipient'), CASE, packet.packetId))).rejects.toThrow('authenticated transaction')
  await expect(as('handler', () => downloadHandoffArchive(actor('handler'), randomUUID(), packet.packetId))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(as('outsider', () => downloadHandoffArchive(actor('outsider'), CASE, packet.packetId))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(state.reads).toBe(before)
})
it('does not promote legacy view-grant metadata into canonical medical release authority', async () => {
  // Declared historical metadata, not a governed grant ceremony or a new runtime write privilege.
  await operator.query(`INSERT INTO document_access_grants(id,organization_id,document_id,user_id,granted_by,can_view,can_download)
    VALUES($1,$2,$3,$4,$5,true,true)`, [randomUUID(), ORG, documentIds.medical, people.recipient, people.handler])
  const packet = await assemble('recipient')
  expect(packet.manifest.documents.included.map(value => value.documentId)).not.toContain(documentIds.medical)
  expect(packet.manifest.documents.withheld).toContainEqual(expect.objectContaining({ documentId: documentIds.medical,
    reason: 'recipient_lacks_class_authority' }))
  const result = await as('recipient', () => downloadHandoffArchive(actor('recipient'), CASE, packet.packetId))
  const zip = await JSZip.loadAsync(result.bytes), pack = JSON.parse(await zip.file('evidence-pack.json')!.async('string'))
  expect(pack.caseRecord.files).toHaveLength(1)
  expect(pack.caseRecord.files.map((value: { documentId: string }) => value.documentId)).not.toContain(documentIds.medical)
})
it('uses a real scoped sensitive-case assignment and refuses expiry during actual archive audit settlement', async () => {
  await as('chief', tx => revokeCaseAssignment(drizzleExecutor(tx), deps, { organizationId: ORG,
    issuerUserId: people.chief, caseId: CASE, relationshipId: recipientRelationship }))
  const expiresAt = new Date(Date.now() + 8000)
  recipientRelationship = await as('chief', tx => assignCase(drizzleExecutor(tx), deps, { organizationId: ORG,
    issuerUserId: people.chief, caseId: CASE, assigneeUserId: people.recipient, relation: 'collaborator',
    permissions: ['read', 'read_internal', 'read_third_party_restricted'], effectiveAt: new Date(Date.now() - 1000), expiresAt }))
  let release: () => void = () => undefined
  let request: Promise<unknown> | undefined
  try {
    const packet = await assemble('recipient')
    expect(packet.manifest.documents.included).toContainEqual(expect.objectContaining({ documentId: documentIds.medical, basis: 'kernel' }))
    const result = await as('recipient', () => downloadHandoffArchive(actor('recipient'), CASE, packet.packetId))
    const zip = await JSZip.loadAsync(result.bytes), document = packet.manifest.documents.included.find(value => value.documentId === documentIds.medical)!
    expect(await zip.file(`documents/${document.documentId}/${document.versionId}.bin`)!.async('nodebuffer')).toEqual(sourceBytes('medical'))
    const audited = new Promise<void>(resolve => { state.onDownloadAudited = resolve })
    state.waitAfterDownloadAudit = new Promise<void>(resolve => { release = resolve })
    request = as('handler', () => downloadHandoffArchive(actor('handler'), CASE, packet.packetId))
    // Mark the pending rejection handled while the explicit owned audit gate waits for the real clock.
    void request.catch(() => undefined)
    await Promise.race([audited, request.then(() => { throw new Error('Archive returned before audit gate') })])
    await delay(Math.max(0, expiresAt.getTime() - Date.now() + 50))
    release()
    await expect(request).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await operator.query("SELECT id FROM audit_logs WHERE resource_id=$1 AND user_id=$2 AND action='grievance_handoff_packet.download'", [packet.packetId, people.handler])).rows).toEqual([])
  } finally {
    release(); state.waitAfterDownloadAudit = null; state.onDownloadAudited = null
    if (request) await Promise.allSettled([request])
    await as('chief', tx => revokeCaseAssignment(drizzleExecutor(tx), deps, { organizationId: ORG,
      issuerUserId: people.chief, caseId: CASE, relationshipId: recipientRelationship }))
    recipientRelationship = await as('chief', tx => assignCase(drizzleExecutor(tx), deps, { organizationId: ORG,
      issuerUserId: people.chief, caseId: CASE, assigneeUserId: people.recipient, relation: 'collaborator',
      permissions: ['read', 'read_internal'], effectiveAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 3600000) }))
  }
})
it('denies a live recipient recusal and restores no recipient session', async () => {
  await as('recipient', (tx) =>
    insertRecusal(drizzleExecutor(tx), {
      organizationId: ORG,
      principalUserId: people.recipient,
      resourceType: 'case',
      resourceId: CASE,
      reason: 'Synthetic packet recusal qualification',
    }),
  )
  await expect(assemble('recipient')).rejects.toMatchObject({ code: 'FORBIDDEN' })
})
it('uses actual formal typed parent and current action projection on the representation service', async () => {
  const view = await as('handler', () => readRepresentationRecords(actor('handler'), CASE))
  expect(view.permissions.canManage).toBe(true)
  await expect(
    as('member', () => readGroupParticipants(actor('member'), CASE)),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(
    as('handler', () =>
      recordRepresentation(
        actor('handler'),
        CASE,
        'final_level_handoff',
        {
          signedOnDay: new Date().toISOString().slice(0, 10),
          signingDelegationId: '7a1f0c2e-5b3d-4e8f-9a6b-1c2d3e4f5a6b',
          receivingComponentRef: 'synthetic component',
          packetDocumentRefs: ['synthetic documentary source'],
          summary: 'Synthetic handoff only',
        },
        null,
      ),
    ),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(
    as('handler', () =>
      addGroupParticipant({ ...actor('handler'), userId: people.member }, CASE, {
        memberUserId: people.member,
        employerPortionRef: 'synthetic',
        consentForm: 'written_signature',
        consentEvidenceRef: 'actual fixture documentary reference',
        consentedAt: new Date().toISOString(),
      }),
    ),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(
    (await as('handler', () => listHandoffPackets(actor('handler'), CASE))).length,
  ).toBeGreaterThan(0)
})
