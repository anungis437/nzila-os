/** Component DB proof; auth/session and kernel ports are explicit fixtures, not native canonical qualification. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { sql } from 'drizzle-orm'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { RLSTx } from '@/lib/db/with-rls-context'
const control = vi.hoisted(() => ({
  allowed: new Set<string>(),
  deniedActions: new Set<string>(),
  failAudit: false,
}))
vi.mock('@/lib/authority/store/read-lock', () => ({
  lockAuthorityReadSet: vi.fn(async () => ({})),
}))
vi.mock('@/lib/authority/store/route-adapter', async () => {
  const actual = await vi.importActual<typeof import('@/lib/authority/store/route-adapter')>(
    '@/lib/authority/store/route-adapter',
  )
  return {
    ...actual,
    decideCase: vi.fn(async (_tx, input: { caseId: string; action: string }) => ({
      effect:
        control.allowed.has(input.caseId) && !control.deniedActions.has(input.action)
          ? 'allow'
          : 'deny',
    })),
  }
})
vi.mock('@/lib/audit/atomic-audit', async () => {
  const { sql } = await import('drizzle-orm'),
    { randomUUID } = await import('node:crypto')
  return {
    persistAtomicAudit: async (
      tx: RLSTx,
      entry: {
        organizationId: string
        userId: string
        action: string
        resourceType: string
        resourceId: string
        details: unknown
      },
    ) => {
      if (control.failAudit) throw Error('injected mandatory audit outage')
      await tx.execute(
        sql`INSERT INTO public.audit_logs(id,organization_id,user_id,action,resource_type,resource_id,details,created_at) VALUES(${randomUUID()}::uuid,${entry.organizationId}::uuid,${entry.userId},${entry.action},${entry.resourceType},${entry.resourceId},${JSON.stringify(entry.details)}::jsonb,transaction_timestamp())`,
      )
    },
  }
})
import {
  createTenantExitRequestIn,
  prepareTenantExitArtifactIn,
  getTenantExitRequestIn,
  downloadTenantExitArtifactIn,
  acknowledgeTenantExitTransferIn,
  cancelTenantExitRequestIn,
} from '../service'
const org = '11111111-1111-4111-8111-111111111111',
  foreignOrg = '22222222-2222-4222-8222-222222222222',
  actor = { userId: 'canonical-officer', organizationId: org },
  other = { userId: 'other-member', organizationId: org },
  caseId = '33333333-3333-4333-8333-333333333333',
  internalId = '44444444-4444-4444-8444-444444444444',
  otherCase = '55555555-5555-4555-8555-555555555555',
  restrictedDocument = '66666666-6666-4666-8666-666666666666',
  workingDocument = '77777777-7777-4777-8777-777777777777'
const pg = new PGlite(),
  db = drizzle(pg)
async function run<T>(who: typeof actor, callback: (tx: RLSTx) => Promise<T>) {
  return db.transaction(async (base) => {
    await base.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
    await base.execute(
      sql`SELECT set_config('app.current_user_id',${who.userId},true),set_config('app.current_org_id',${who.organizationId},true),set_config('fixture.session_verified','true',true)`,
    )
    const tx = new Proxy(base, {
      get(target, key) {
        if (key === 'execute')
          return async (value: Parameters<typeof base.execute>[0]) => {
            const result = await target.execute(value)
            return Array.isArray(result) ? result : result.rows
          }
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    return callback(tx as unknown as RLSTx)
  })
}
const create = () =>
  run(actor, (tx) =>
    createTenantExitRequestIn(tx, actor, {
      operationId: randomUUID(),
      reason: 'Controlled selected-case export',
      cases: [
        { kind: 'claim', id: caseId },
        { kind: 'claim', id: otherCase },
      ],
    }),
  )
beforeAll(async () => {
  vi.stubEnv('EVIDENCE_SEAL_KEY', 'a'.repeat(64))
  await pg.exec(`CREATE ROLE union_eyes_runtime;CREATE ROLE union_eyes_system;CREATE SCHEMA user_management;GRANT USAGE ON SCHEMA public,user_management TO union_eyes_runtime;CREATE TABLE organizations(id uuid PRIMARY KEY);INSERT INTO organizations VALUES('${org}'),('${foreignOrg}');
 CREATE FUNCTION user_management.auth_business_org_authorized(target uuid,roles text[]) RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('fixture.session_verified',true)='true' AND target=NULLIF(current_setting('app.current_org_id',true),'')::uuid$$;
 CREATE FUNCTION public.ue_case_domain_row_current(value xid) RETURNS boolean LANGUAGE sql AS $$SELECT value::text::bigint=(txid_current()%4294967296)$$;
 CREATE TABLE audit_logs(id uuid PRIMARY KEY,audit_id text,organization_id uuid,user_id text,action text,resource_type text,resource_id text,details jsonb,created_at timestamptz,content_hash text,previous_hash text);
 CREATE TABLE ue_authority_delegations(organization_id uuid,delegate_user_id text,delegator_user_id text,status text,revoked_at timestamptz);
 CREATE TABLE claims(id uuid PRIMARY KEY,claim_id uuid UNIQUE,organization_id uuid,claim_number text,claim_type text,status text,priority text,incident_date timestamptz,location text,description text,desired_outcome text,filed_date timestamptz,resolved_at timestamptz,closed_at timestamptz,created_at timestamptz,updated_at timestamptz,member_id text,metadata jsonb,attachments jsonb);
 CREATE TABLE claim_updates(id uuid PRIMARY KEY,update_id uuid,claim_id uuid,update_type text,message text,created_by text,is_internal boolean,visibility_scope text,created_at timestamptz,metadata jsonb);
 CREATE TABLE documents(id uuid PRIMARY KEY,organization_id uuid,title text,name text,uploaded_by text,privacy_label text,status text,deleted_at timestamptz,contains_legal_privilege boolean,contains_medical_sensitive boolean,medical_sensitive boolean,disciplinary_sensitive boolean,member_pii boolean);
 CREATE TABLE document_links(organization_id uuid,document_id uuid,linked_entity_type text,linked_entity_id uuid);
 GRANT SELECT,INSERT ON audit_logs TO union_eyes_runtime;GRANT SELECT ON organizations,claims,claim_updates,ue_authority_delegations,documents,document_links TO union_eyes_runtime;
 INSERT INTO documents VALUES('${restrictedDocument}','${org}','Never include restricted medical title','never-include-restricted.pdf','other-member','team_confidential','active',NULL,false,true,false,false,false),
  ('${workingDocument}','${org}','Never include working title','never-include-working.pdf','other-member','team_confidential','active',NULL,false,false,false,false,false);
 INSERT INTO document_links VALUES('${org}','${restrictedDocument}','case','${caseId}'),('${org}','${workingDocument}','case','${caseId}');
 INSERT INTO claims(id,claim_id,organization_id,description,status,metadata,attachments,member_id) VALUES('${internalId}','${caseId}','${org}','Authorized narrative','submitted','{"private":"never include metadata"}','[{"secret":"never include attachments"}]','never-include-identity');
 INSERT INTO claim_updates(id,claim_id,message,visibility_scope,is_internal,metadata) VALUES('${randomUUID()}','${internalId}','Member note','member',false,'{"secret":"never include note metadata"}'),('${randomUUID()}','${internalId}','Staff note','staff',true,'{}'),('${randomUUID()}','${internalId}','Never include admin note','admin',true,'{}');`)
  await pg.exec(
    readFileSync(
      new URL(
        '../../../db/migrations-platform/0116_tenant_exit_selected_case_artifacts.sql',
        import.meta.url,
      ),
      'utf8',
    ).replaceAll('--> statement-breakpoint', ''),
  )
  await pg.exec(
    readFileSync(
      new URL(
        '../../../db/migrations-cache/0083_tenant_exit_requester_rls_closure.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  )
}, 30000)
beforeEach(() => {
  control.allowed = new Set([caseId])
  control.deniedActions = new Set()
  control.failAudit = false
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await pg.close()
})
describe('selected-case tenant exit database components', () => {
  it('persists idempotent requester-private requests and refuses changed retry scope', async () => {
    const input = {
        operationId: randomUUID(),
        reason: 'Private request',
        cases: [{ kind: 'claim' as const, id: caseId }],
      },
      a = await run(actor, (tx) => createTenantExitRequestIn(tx, actor, input)),
      b = await run(actor, (tx) => createTenantExitRequestIn(tx, actor, input))
    expect(b.id).toBe(a.id)
    await expect(
      run(actor, (tx) => createTenantExitRequestIn(tx, actor, { ...input, reason: 'Changed' })),
    ).rejects.toMatchObject({ kind: 'conflict' })
    await expect(run(other, (tx) => getTenantExitRequestIn(tx, other, a.id))).rejects.toMatchObject(
      { kind: 'not_found' },
    )
    const rows = await run({ ...actor, organizationId: foreignOrg }, (tx) =>
      tx.execute(sql`SELECT id FROM ue_tenant_exit_requests WHERE id=${a.id}::uuid`),
    )
    expect(rows).toHaveLength(0)
  })
  it('captures fixed fields/member-staff notes, encrypts exact bytes, and checks current authority at release', async () => {
    const request = await create(),
      ready = await run(actor, (tx) => prepareTenantExitArtifactIn(tx, actor, request.id))
    expect(ready.status).toBe('partial_ready')
    expect(ready.artifact?.state).toBe('stored_verified')
    const saved = (
      await pg.query<{ ciphertext: Uint8Array }>(
        'SELECT ciphertext FROM ue_tenant_exit_artifacts WHERE request_id=$1',
        [request.id],
      )
    ).rows[0]
    expect(Buffer.from(saved.ciphertext).includes(Buffer.from('Authorized narrative'))).toBe(false)
    const download = await run(actor, (tx) => downloadTenantExitArtifactIn(tx, actor, request.id)),
      payload = JSON.parse(download.bytes.toString())
    expect(payload.boundaries.organizationComplete).toBe(false)
    expect(payload.caseEvidence).toHaveLength(1)
    expect(payload.caseEvidence[0].pack.caseRecord.claimId).toBe(caseId)
    expect(
      payload.caseEvidence[0].pack.notes.map((n: { message: string }) => n.message).sort(),
    ).toEqual(['Member note', 'Staff note'])
    expect(download.bytes.toString()).not.toMatch(/never.include|Never include/)
    control.allowed.clear()
    await expect(
      run(actor, (tx) => downloadTenantExitArtifactIn(tx, actor, request.id)),
    ).rejects.toMatchObject({ kind: 'authority_changed' })
    expect(
      (await pg.query('SELECT id FROM ue_tenant_exit_artifacts WHERE request_id=$1', [request.id]))
        .rows,
    ).toHaveLength(1)
  })
  it('withholds a medical-flagged linked document from a requester without class authority and records it as packets do', async () => {
    control.deniedActions = new Set(['case:read_third_party_restricted'])
    const request = await create()
    await run(actor, (tx) => prepareTenantExitArtifactIn(tx, actor, request.id))
    const download = await run(actor, (tx) => downloadTenantExitArtifactIn(tx, actor, request.id)),
      pack = JSON.parse(download.bytes.toString()).caseEvidence[0].pack
    expect(pack.classWithholding).toEqual({
      documentClassPolicy: { version: 'ue-document-class/provisional-1', approvedBy: null },
      included: [{ documentId: workingDocument, class: 'union_working' }],
      withheld: [
        {
          documentId: restrictedDocument,
          class: 'third_party_restricted',
          reason: 'recipient_lacks_class_authority',
          requiredAuthority: 'case:read_third_party_restricted',
        },
      ],
    })
    expect(download.bytes.toString()).not.toMatch(/never.include|Never include/)
  })
  it('references the restricted linked document when the requester holds its class authority', async () => {
    const request = await create()
    await run(actor, (tx) => prepareTenantExitArtifactIn(tx, actor, request.id))
    const download = await run(actor, (tx) => downloadTenantExitArtifactIn(tx, actor, request.id)),
      pack = JSON.parse(download.bytes.toString()).caseEvidence[0].pack
    expect(pack.classWithholding.withheld).toEqual([])
    expect(pack.classWithholding.included).toEqual([
      { documentId: restrictedDocument, class: 'third_party_restricted' },
      { documentId: workingDocument, class: 'union_working' },
    ])
    expect(download.bytes.toString()).not.toMatch(/never.include|Never include/)
  })
  it('requires actual download and exact digest before a same-recipient transfer acknowledgement', async () => {
    const request = await create()
    await run(actor, (tx) => prepareTenantExitArtifactIn(tx, actor, request.id))
    const info = await run(actor, (tx) => getTenantExitRequestIn(tx, actor, request.id))
    if (!info.artifact || info.artifact.state !== 'stored_verified')
      throw Error('fixture artifact missing')
    const input = {
      artifactId: info.artifact.id,
      sha256: info.artifact.sha256,
      bytes: info.artifact.bytes,
      confirmation: 'downloaded_and_digest_verified',
      downloadToken: '0'.repeat(64),
    }
    await expect(
      run(actor, (tx) => acknowledgeTenantExitTransferIn(tx, actor, request.id, input)),
    ).rejects.toMatchObject({ kind: 'download_required' })
    input.downloadToken = (
      await run(actor, (tx) => downloadTenantExitArtifactIn(tx, actor, request.id))
    ).downloadToken
    await expect(
      run(actor, (tx) =>
        acknowledgeTenantExitTransferIn(tx, actor, request.id, {
          ...input,
          sha256: '0'.repeat(64),
        }),
      ),
    ).rejects.toMatchObject({ kind: 'conflict' })
    expect(
      (await run(actor, (tx) => acknowledgeTenantExitTransferIn(tx, actor, request.id, input)))
        .status,
    ).toBe('transfer_recorded')
    expect(
      (await run(actor, (tx) => acknowledgeTenantExitTransferIn(tx, actor, request.id, input)))
        .status,
    ).toBe('transfer_recorded')
  })
  it('rolls preparation back on mandatory audit failure without orphan ciphertext or promoted status', async () => {
    const request = await create()
    control.failAudit = true
    await expect(
      run(actor, (tx) => prepareTenantExitArtifactIn(tx, actor, request.id)),
    ).rejects.toThrow(/injected mandatory audit outage/)
    control.failAudit = false
    expect(
      (await pg.query('SELECT id FROM ue_tenant_exit_artifacts WHERE request_id=$1', [request.id]))
        .rows,
    ).toHaveLength(0)
    expect((await run(actor, (tx) => getTenantExitRequestIn(tx, actor, request.id))).status).toBe(
      'requested',
    )
  })
  it('records honest blocked scope and never infers institution controller or deletion authority', async () => {
    const request = await create()
    control.allowed.clear()
    const value = await run(actor, (tx) => prepareTenantExitArtifactIn(tx, actor, request.id))
    expect(value.status).toBe('blocked')
    expect(value.artifact).toBeNull()
    expect(value.institutionDisposition).toBe('blocked_missing_adopted_controller_retention_holds')
  })
  it('refuses raw phase promotion, retained mutations/deletion, and release after cancellation', async () => {
    const request = await create()
    await expect(
      run(actor, (tx) =>
        tx.execute(
          sql`UPDATE ue_tenant_exit_requests SET status='partial_ready',revision=revision+1 WHERE id=${request.id}::uuid`,
        ),
      ),
    ).rejects.toThrow()
    await run(actor, (tx) => prepareTenantExitArtifactIn(tx, actor, request.id))
    for (const query of [
      sql`UPDATE ue_tenant_exit_artifacts SET plaintext_sha256=${'0'.repeat(64)} WHERE request_id=${request.id}::uuid`,
      sql`DELETE FROM ue_tenant_exit_artifacts WHERE request_id=${request.id}::uuid`,
      sql`DELETE FROM ue_tenant_exit_requests WHERE id=${request.id}::uuid`,
    ])
      await expect(run(actor, (tx) => tx.execute(query))).rejects.toThrow()
    await run(actor, (tx) => cancelTenantExitRequestIn(tx, actor, request.id))
    await expect(
      run(actor, (tx) => downloadTenantExitArtifactIn(tx, actor, request.id)),
    ).rejects.toMatchObject({ kind: 'artifact_unavailable' })
  })
})

it('never promotes a fake raw audit marker and physically retains receipt evidence', async () => {
  const request = await create()
  await run(actor, (tx) => prepareTenantExitArtifactIn(tx, actor, request.id))
  const event = randomUUID()
  await run(actor, (tx) =>
    tx.execute(sql`INSERT INTO audit_logs(id,organization_id,user_id,action,resource_type,resource_id,details,created_at)
  VALUES(${event}::uuid,${org}::uuid,${actor.userId},'tenant_exit.request.transfer_recorded','ue_tenant_exit_requests',${request.id},'{}'::jsonb,transaction_timestamp())`),
  )
  const value = await run(actor, (tx) => getTenantExitRequestIn(tx, actor, request.id))
  expect(value.status).toBe('blocked')
  expect(value.transfer).toBeNull()
  expect(value.blockReason).toBe('receipt_verification_failed')
  await expect(
    pg.query('UPDATE audit_logs SET details=$1::jsonb WHERE id=$2', ['{}', event]),
  ).rejects.toMatchObject({
    code: '23514',
    message: expect.stringContaining('TENANT_EXIT_AUDIT_RETAINED'),
  })
  await expect(pg.query('DELETE FROM audit_logs WHERE id=$1', [event])).rejects.toMatchObject({
    code: '23514',
    message: expect.stringContaining('TENANT_EXIT_AUDIT_RETAINED'),
  })
})
it('refuses unaudited raw genesis and a writable receipt-confirmed phase', async () => {
  const rawId = randomUUID()
  let failure: unknown
  try {
    await run(actor, (tx) =>
      tx.execute(sql`INSERT INTO ue_tenant_exit_requests(id,organization_id,user_id,operation_id,purpose,reason,selected_cases,status,revision,institution_disposition,created_at,updated_at)
  VALUES(${rawId}::uuid,${org}::uuid,${actor.userId},${randomUUID()}::uuid,'ue_tenant_exit_selected_cases_v1','Raw fixture',${JSON.stringify([{ kind: 'claim', id: caseId }])}::jsonb,'requested',0,'blocked_missing_adopted_controller_retention_holds',transaction_timestamp(),transaction_timestamp())`),
    )
  } catch (error) {
    failure = error
  }
  while (
    failure &&
    typeof failure === 'object' &&
    'cause' in failure &&
    (failure as { cause: unknown }).cause
  )
    failure = (failure as { cause: unknown }).cause
  expect(failure).toMatchObject({
    code: '23514',
    message: expect.stringContaining('TENANT_EXIT_MANDATORY_ATOMIC_AUDIT_REQUIRED'),
  })
  expect(
    (await pg.query('SELECT id FROM ue_tenant_exit_requests WHERE id=$1', [rawId])).rows,
  ).toHaveLength(0)
  const request = await create()
  await expect(
    run(actor, (tx) =>
      tx.execute(
        sql`UPDATE ue_tenant_exit_requests SET status='transfer_recorded',revision=revision+1 WHERE id=${request.id}::uuid`,
      ),
    ),
  ).rejects.toThrow()
})
