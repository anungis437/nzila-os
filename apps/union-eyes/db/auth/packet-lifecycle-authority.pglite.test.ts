/** Actual canonical auth SQL/RLS with declared synthetic instruments; not native governance, HTTP or delivery qualification. */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { caseDomainFixture } from '../__tests__/case-primary-domain-testkit'
import { compilePacketReceiptAuthoritySql, PACKET_RECEIPT_AUTHORITY_BODY, PACKET_RECEIPT_POLICIES,
  PACKET_RECEIPT_CATALOG_QUERY, packetReceiptAuthorityViolations } from './packet-lifecycle-authority'
import { CASE_DOMAIN_AUTHORIZED_BODY } from './case-primary-domain-guards'
let f: Awaited<ReturnType<typeof caseDomainFixture>>
const packet = randomUUID(), attestation = randomUUID(), handoff = randomUUID(), sha = 'a'.repeat(64)
const signatureOperation = randomUUID(), downloadId = randomUUID(), nonce = randomUUID()
beforeAll(async () => {
  f = await caseDomainFixture()
  await f.db.exec(`
    CREATE TABLE public.grievance_handoff_packets(id uuid PRIMARY KEY,organization_id uuid,case_kind text,claim_id uuid,grievance_id uuid,handoff_record_id uuid,recipient_user_id text,packet_sha256 text,assembled_by text,assembled_at timestamptz,included_documents integer,withheld_documents integer,manifest jsonb,content jsonb);
    CREATE TABLE public.grievance_representation_records(id uuid PRIMARY KEY,organization_id uuid,case_kind text,claim_id uuid,grievance_id uuid,parent_record_id uuid,record_kind text,recorded_by text,recorded_at timestamptz,payload jsonb,actor_office text);
    ALTER TABLE public.grievance_handoff_packets ENABLE ROW LEVEL SECURITY;ALTER TABLE public.grievance_handoff_packets FORCE ROW LEVEL SECURITY;
    ALTER TABLE public.grievance_representation_records ENABLE ROW LEVEL SECURITY;ALTER TABLE public.grievance_representation_records FORCE ROW LEVEL SECURITY;
    ALTER TABLE public.grievance_handoff_packets OWNER TO ue_v2_owner;ALTER TABLE public.grievance_representation_records OWNER TO ue_v2_owner;`)
  await f.seed(async () => {
    await f.db.query('DELETE FROM public.claims WHERE claim_id=$1', [f.caseId])
    await f.db.query('INSERT INTO public.grievances(id,organization_id,represented_member_user_id,has_legal_implications,is_confidential) VALUES($1,$2,$3,false,false)', [f.caseId, f.org, f.member])
    await f.db.query('UPDATE public.case_authority_scopes SET claim_id=NULL,grievance_id=$1 WHERE organization_id=$2 AND case_id=$1', [f.caseId, f.org])
  })
  await f.db.exec(compilePacketReceiptAuthoritySql())
  await f.db.query(`INSERT INTO public.grievance_handoff_packets(id,organization_id,case_kind,claim_id,grievance_id,handoff_record_id,recipient_user_id,packet_sha256) VALUES($1,$2,'grievance',NULL,$3,$4,$5,$6)`, [packet, f.org, f.caseId, handoff, f.actor, sha])
  await f.db.query(`INSERT INTO public.grievance_representation_records VALUES($1,$2,'grievance',NULL,$3,$4,'packet_executive_attestation','declared-executive',now()-interval '1 minute',$5,'president')`,
    [attestation, f.org, f.caseId, handoff, { purpose: 'ue-packet-executive-attestation/1', organizationId: f.org, caseKind: 'grievance',
      caseId: f.caseId, packetId: packet, packetSha256: sha, recipientUserId: f.actor, handoffRecordId: handoff,
      signedBy: 'declared-executive', executiveOffice: 'president', operationId: signatureOperation, sourceSha256: 'e'.repeat(64), seal: 'b'.repeat(64) }])
  await f.audit(f.db, 'declared-executive', 'grievance_handoff_packet.packet_executive_attestation', 'grievance_representation_records', attestation,
    { packetId: packet, packetSha256: sha, recipientUserId: f.actor, operationId: signatureOperation, sourceSha256: 'e'.repeat(64), seal: 'b'.repeat(64) })
  // Explicit synthetic chronology; this component fixture is not a wall-clock precision proof.
  await f.db.query("UPDATE audit_logs SET created_at=clock_timestamp()-interval '30 seconds' WHERE action='grievance_handoff_packet.packet_executive_attestation'")
  await f.db.query(`INSERT INTO public.audit_logs(id,audit_id,created_at,updated_at,organization_id,user_id,action,resource_type,resource_id,details)
    VALUES($1,gen_random_uuid(),clock_timestamp(),clock_timestamp(),$2,$3,'grievance_handoff_packet.download','grievance_handoff_packets',$4,$5)`,
    [downloadId,f.org,f.actor,packet,{sourcePacketSha256:sha,recipientUserId:f.actor,archiveSha256:'c'.repeat(64),
      attestationRecordId:attestation,attestationSeal:'b'.repeat(64),sourceSha256:'e'.repeat(64),downloadNonce:nonce}])
  await f.audit(f.db,f.actor,'grievance_handoff_packet.download_proof','grievance_handoff_packets',packet,{downloadAuditId:downloadId,evidence:{
    purpose:'ue-packet-download-evidence/1',organizationId:f.org,caseKind:'grievance',caseId:f.caseId,packetId:packet,packetSha256:sha,
    recipientUserId:f.actor,downloadedBy:f.actor,handoffRecordId:handoff,attestationRecordId:attestation,attestationSeal:'b'.repeat(64),
    sourceSha256:'e'.repeat(64),downloadAuditId:downloadId,downloadNonce:nonce,archiveSha256:'c'.repeat(64),seal:'f'.repeat(64)}})
}, 60000)
afterAll(async () => { await f?.db.close() })
const permitted = (user = f.actor, overrides: unknown[] = []) => f.tenant(user, async tx =>
  (await tx.query<{ allowed: boolean }>('SELECT public.ue_packet_receipt_authorized($1,$2,$3,$4,$5) allowed',
    [f.org, f.caseId, packet, attestation, sha].map((v, i) => overrides[i] ?? v))).rows[0].allowed)
it('admits the exact named current recipient through real SQL standing/relationship and post-sign download checks', async () => {
  expect(await permitted()).toBe(true)
})
it('does not modify the generic action gate or expose action/principal parameters', () => {
  expect(CASE_DOMAIN_AUTHORIZED_BODY).not.toContain("requested_action<>'case:read_internal'")
  expect(PACKET_RECEIPT_AUTHORITY_BODY).toContain("requested_action CONSTANT text:='case:read_internal'")
  expect(PACKET_RECEIPT_AUTHORITY_BODY).toContain("m.kind='emergency_access'")
  expect(PACKET_RECEIPT_AUTHORITY_BODY).toContain("m.powers <@ ARRAY['read','read_internal']")
})
it('admits only the exact source-owned function, policies, reader role, columns and ACL', async () => {
  const rows = (await f.db.query(PACKET_RECEIPT_CATALOG_QUERY)).rows
  expect(packetReceiptAuthorityViolations(rows)).toEqual([])
  for (const altered of [{ owner: 'postgres' }, { prosrc: 'SELECT true' }, { allowed: false }, { reader_columns_present: false },
    { reader_public_create: true }, { reader_role_safe: false }, { public_execute: true }, { exact_execute_acl: false },
    { proargnames: ['actor', 'action'] }, { policies: [] }]) {
    const changed = structuredClone(rows); Object.assign(changed.find(r => r.role === 'union_eyes_runtime')!, altered)
    expect(packetReceiptAuthorityViolations(changed)).not.toEqual([])
  }
  for (const altered of [{ roles: ['union_eyes_runtime'] }, { qual: 'true' }, { qual: '(true OR false)' }, { cmd: 'ALL' }, { with_check: 'true' }]) {
    const changed = structuredClone(rows)
    for (const row of changed) Object.assign((row.policies as Record<string, unknown>[])[0], altered)
    expect(packetReceiptAuthorityViolations(changed)).not.toEqual([])
  }
})
it('denies arbitrary staff, other tenant/parent/packet/signature/digest and absent downloads', async () => {
  expect(await permitted('collaborator')).toBe(false)
  for (let i = 0; i < 5; i++) {
    const args: unknown[] = []; args[i] = i === 4 ? 'd'.repeat(64) : randomUUID()
    expect(await permitted(f.actor, args)).toBe(false)
  }
  await f.db.query("UPDATE public.audit_logs SET details=details-'archiveSha256' WHERE resource_id=$1", [packet])
  try { expect(await permitted()).toBe(false) } finally {
    await f.db.query("UPDATE public.audit_logs SET details=details||jsonb_build_object('archiveSha256',$2::text) WHERE resource_id=$1", [packet, 'c'.repeat(64)])
  }
})
it('denies canonical inactive membership, expired sessions and current relationship revocation', async () => {
  await f.db.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2', [f.org, f.actor])
  try { expect(await permitted()).toBe(false) } finally { await f.db.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2', [f.org, f.actor]) }
  await f.seed(() => f.db.query("UPDATE public.ue_authority_resource_relationships SET status='revoked',revoked_at=now(),revoked_by='declared-revoker' WHERE principal_user_id=$1 AND resource_id=$2", [f.actor, f.caseId]))
  try { expect(await permitted()).toBe(false) } finally {
    await f.seed(() => f.db.query("UPDATE public.ue_authority_resource_relationships SET status='active',revoked_at=NULL,revoked_by=NULL WHERE principal_user_id=$1 AND resource_id=$2", [f.actor, f.caseId]))
  }
  await f.db.query("UPDATE user_management.user_sessions SET expires_at=now()-interval '1 minute' WHERE user_id=$1", [f.actor])
  try { expect(await permitted()).toBe(false) } finally { await f.db.query("UPDATE user_management.user_sessions SET expires_at=now()+interval '1 hour' WHERE user_id=$1", [f.actor]) }
})
it('retains context restoration and scoped reader-only policies with typed role-array transport', async () => {
  await f.tenant(f.actor, async tx => {
    await tx.query('SELECT public.ue_packet_receipt_authorized($1,$2,$3,$4,$5)', [f.org, f.caseId, packet, attestation, sha])
    expect((await tx.query<{ value: string | null }>("SELECT nullif(current_setting('ue.case_domain_org',true),'') value")).rows[0].value).toBeNull()
  })
  const rows = (await f.db.query<{ policyname: string; roles: string[]; qual: string }>(`SELECT policyname,roles::text[] AS roles,qual
    FROM pg_policies WHERE policyname=ANY($1::text[]) ORDER BY policyname`, [PACKET_RECEIPT_POLICIES.map(x => x.name)])).rows
  expect(rows).toHaveLength(6)
  for (const row of rows) expect(row.roles).toEqual(['nzila_auth_org_authority_reader'])
  expect((await f.db.query<{ ok: boolean }>("SELECT has_function_privilege('union_eyes_system','public.ue_packet_receipt_authorized(uuid,uuid,uuid,uuid,text,uuid)','EXECUTE') ok")).rows[0].ok).toBe(false)
})

it('requires an exact attestation-bound producer proof, not a pre-sign download or another audit identifier',async()=>{
  await f.db.query("UPDATE public.audit_logs SET details=details-'attestationRecordId' WHERE id=$1",[downloadId])
  try{expect(await permitted()).toBe(false)}finally{await f.db.query("UPDATE public.audit_logs SET details=details||jsonb_build_object('attestationRecordId',$2::text) WHERE id=$1",[downloadId,attestation])}
  await f.tenant(f.actor,async tx=>expect((await tx.query<{allowed:boolean}>('SELECT public.ue_packet_receipt_authorized($1,$2,$3,$4,$5,$6) allowed',[f.org,f.caseId,packet,attestation,sha,randomUUID()])).rows[0].allowed).toBe(false))
})
