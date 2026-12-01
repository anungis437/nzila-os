import path from 'node:path'
/** Current SQL protections on declared synthetic sources. Actual governance/session service proof is a separate native gate. */
import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core'
import { SQL } from 'drizzle-orm'
import { grievanceRepresentationRecords } from '../schema/representation-workflows-schema'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { caseDomainFixture } from '../__tests__/case-primary-domain-testkit'
import { compilePacketReceiptAuthoritySql } from './packet-lifecycle-authority'
import { ENTERPRISE_WORKFLOW_GUARDS } from './enterprise-workflow-guards'
import { compileGuardFunction, inspectPhysicalGuards, planPhysicalGuards } from './physical-guard-catalog'
import { PACKET_LIFECYCLE_GUARDS } from './packet-lifecycle-guards'
import { sealPacketAttestation, sealPacketReceipt, sealPacketDownloadEvidence } from '@/lib/representation-workflows/packet-lifecycle-seal'
let f: Awaited<ReturnType<typeof caseDomainFixture>>
const signature = randomUUID(), packet = randomUUID(), handoff = randomUUID()
const sha = 'a'.repeat(64), key = 'controlled-pglite-packet-lifecycle-signing-key'
let signedId: ReturnType<typeof randomUUID>, signed: ReturnType<typeof sealPacketAttestation>
beforeAll(async () => {
  f = await caseDomainFixture()
  await f.db.exec(`
    CREATE TABLE public.document_links(organization_id uuid,document_id uuid,linked_entity_id uuid,linked_entity_type text);
    CREATE TABLE public.grievance_handoff_packets(id uuid PRIMARY KEY,organization_id uuid,case_kind text DEFAULT 'grievance',claim_id uuid,grievance_id uuid,handoff_record_id uuid,recipient_user_id text,packet_sha256 text,manifest jsonb,assembled_by text,assembled_at timestamptz,included_documents integer,withheld_documents integer,content jsonb);
    CREATE TABLE public.grievance_representation_records(id uuid PRIMARY KEY,organization_id uuid,case_kind text DEFAULT 'grievance',claim_id uuid,grievance_id uuid,parent_record_id uuid,record_kind text,recorded_by text,recorded_at timestamptz,payload jsonb,actor_office text,
      CONSTRAINT grievance_representation_records_record_kind_check CHECK(record_kind IN ('final_level_handoff','handoff_receipt')),
      CONSTRAINT grievance_representation_records_parent_ck CHECK((record_kind='handoff_receipt')=(parent_record_id IS NOT NULL)));
    CREATE TABLE public.user_signatures(id uuid PRIMARY KEY,organization_id uuid,user_id text,image_hash varchar(64),display_name varchar(255),display_title varchar(255),is_active boolean);
    GRANT SELECT,INSERT ON public.grievance_handoff_packets,public.grievance_representation_records TO union_eyes_runtime;
    GRANT SELECT ON public.document_links,public.ue_authority_delegations,public.ue_authority_resource_relationships TO union_eyes_runtime;
    GRANT SELECT,INSERT,UPDATE ON public.user_signatures TO union_eyes_runtime;`)
  for (const table of ['grievance_handoff_packets', 'grievance_representation_records', 'user_signatures']) {
    await f.db.exec(`ALTER TABLE public.${table} OWNER TO ue_v2_owner;ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;
      CREATE POLICY fixture_org ON public.${table} TO union_eyes_runtime USING(organization_id::text=current_setting('app.current_org_id',true)) WITH CHECK(organization_id::text=current_setting('app.current_org_id',true));`)
  }
  await f.seed(async () => {
    await f.db.query('DELETE FROM public.claims WHERE claim_id=$1', [f.caseId])
    await f.db.query('INSERT INTO public.grievances(id,organization_id,represented_member_user_id,has_legal_implications,is_confidential) VALUES($1,$2,$3,false,false)', [f.caseId, f.org, f.member])
    await f.db.query('UPDATE public.case_authority_scopes SET claim_id=NULL,grievance_id=$1 WHERE organization_id=$2 AND case_id=$1', [f.caseId, f.org])
    await f.db.query("UPDATE user_management.organization_users SET role='president' WHERE organization_id=$1 AND user_id=$2", [f.org, f.actor])
    const rule = (await f.db.query<{ issuance_rule_id: string }>('SELECT issuance_rule_id FROM public.ue_authority_resource_relationships WHERE principal_user_id=$1 AND resource_id=$2', [f.actor, f.caseId])).rows[0]
    await f.db.query(`INSERT INTO public.ue_authority_resource_relationships(organization_id,principal_user_id,resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,permissions,effective_at)
      VALUES($1,'collaborator','case',$2,'collaborator','explicit','declared-issuer',$3,ARRAY['read','read_internal'],now()-interval '1 hour')`, [f.org, f.caseId, rule.issuance_rule_id])
  })
  await f.db.query(`INSERT INTO public.grievance_representation_records VALUES($1,$2,'grievance',NULL,$3,NULL,'final_level_handoff',$4,now()-interval '1 hour','{"summary":"Preserved documentary source"}', 'president')`, [handoff, f.org, f.caseId, f.actor])
  await f.db.query(`INSERT INTO public.grievance_handoff_packets(id,organization_id,case_kind,claim_id,grievance_id,handoff_record_id,recipient_user_id,packet_sha256,manifest) VALUES($1,$2,'grievance',NULL,$3,$4,'collaborator',$5,$6)`, [packet, f.org, f.caseId, handoff, sha,
    { contentPolicy: { mode: 'internal', purpose: 'final_level_handoff' } }])
  await f.db.query(`INSERT INTO public.user_signatures VALUES($1,$2,$3,$4,'Synthetic Executive',NULL,true)`, [signature, f.org, f.actor, 'c'.repeat(64)])
  await f.db.exec(compilePacketReceiptAuthoritySql())
  await f.db.exec(readFileSync(new URL('../migrations-platform/0112_packet_lifecycle.sql', import.meta.url), 'utf8'))
  for (const fn of PACKET_LIFECYCLE_GUARDS.functions) await f.db.exec(`ALTER FUNCTION public.${fn.name}() OWNER TO ue_v2_owner`)
  const immutable = ENTERPRISE_WORKFLOW_GUARDS.flatMap(c => c.functions).find(fn => fn.name === 'representation_append_only')!
  await f.db.exec(compileGuardFunction(immutable).join('\n'))
  await f.db.exec('CREATE TRIGGER fixture_existing_immutable BEFORE UPDATE OR DELETE ON public.grievance_representation_records FOR EACH ROW EXECUTE FUNCTION public.representation_append_only()')
}, 60000)
afterAll(async () => { await f?.db.close() })
async function at(tx: typeof f.db) { return new Date((await tx.query<{ at: string }>("SELECT date_trunc('milliseconds',clock_timestamp())::text at")).rows[0].at).toISOString() }
async function signatureValue(tx: typeof f.db, operationId: string = randomUUID()) {
  return sealPacketAttestation({ purpose: 'ue-packet-executive-attestation/1', organizationId: f.org, caseKind: 'grievance', caseId: f.caseId,
    packetId: packet, packetSha256: sha, recipientUserId: 'collaborator', handoffRecordId: handoff, operationId, sourceSha256: 'b'.repeat(64),
    signedBy: f.actor, executiveOffice: 'president', signedAt: await at(tx), signatureId: signature, imageHash: 'c'.repeat(64), displayName: 'Synthetic Executive', displayTitle: null }, key)
}
async function insert(tx: typeof f.db, actor: string, id: ReturnType<typeof randomUUID>, value: ReturnType<typeof sealPacketAttestation> | ReturnType<typeof sealPacketReceipt>, audit = true) {
  const executive = value.purpose === 'ue-packet-executive-attestation/1', kind = executive ? 'packet_executive_attestation' : 'packet_recipient_receipt'
  await tx.query(`INSERT INTO public.grievance_representation_records(id,organization_id,case_kind,grievance_id,parent_record_id,record_kind,recorded_by,recorded_at,payload,actor_office)
    VALUES($1,$2,'grievance',$3,$4,$5,$6,$7,$8,$9)`, [id, f.org, f.caseId,
    executive ? value.handoffRecordId : value.attestationRecordId, kind, actor, executive ? value.signedAt : value.receivedAt, value, executive ? value.executiveOffice : null])
  if (audit) await f.audit(tx, actor, 'grievance_handoff_packet.' + kind, 'grievance_representation_records', id,
    { operationId: value.operationId, packetId: value.packetId, packetSha256: value.packetSha256, seal: value.seal, recipientUserId: value.recipientUserId })
}
it('installs exact additive function/trigger metadata without claiming the entire historical guard family', async () => {
  const actual = await inspectPhysicalGuards(PACKET_LIFECYCLE_GUARDS, async text => (await f.db.query(text)).rows)
  const plan = planPhysicalGuards(PACKET_LIFECYCLE_GUARDS, actual)
  expect(plan.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  expect(plan.statements).toEqual([])
})
it('a missing mandatory audit rolls the real signature row back, retaining the documentary source', async () => {
  const id = randomUUID()
  await expect(f.tenant(f.actor, async tx => insert(tx, f.actor, id, await signatureValue(tx), false))).rejects.toThrow('PACKET_LIFECYCLE_MANDATORY_AUDIT_REQUIRED')
  expect((await f.db.query('SELECT id FROM public.grievance_representation_records WHERE id=$1', [id])).rows).toEqual([])
  expect((await f.db.query<{ payload: unknown }>('SELECT payload FROM public.grievance_representation_records WHERE id=$1', [handoff])).rows[0].payload)
    .toEqual({ summary: 'Preserved documentary source' })
})
it('persists the actor-owned active signature and audit atomically on the exact immutable source', async () => {
  signedId = randomUUID()
  await f.tenant(f.actor, async tx => { signed = await signatureValue(tx); await insert(tx, f.actor, signedId, signed) })
  expect((await f.db.query<{ recorded_by: string; payload: unknown }>('SELECT recorded_by,payload FROM public.grievance_representation_records WHERE id=$1', [signedId])).rows[0])
    .toEqual({ recorded_by: f.actor, payload: signed })
})
it('refuses a different actor, profile, parent source, timestamp and duplicate packet attestation', async () => {
  await expect(f.tenant('collaborator', async tx => insert(tx, 'collaborator', randomUUID(), await signatureValue(tx)))).rejects.toThrow()
  for (const change of [{ signatureId: randomUUID() }, { recipientUserId: 'other' }, { packetSha256: 'd'.repeat(64) }, { signedAt: '2020-01-01T00:00:00.000Z' }])
    await expect(f.tenant(f.actor, async tx => insert(tx, f.actor, randomUUID(), { ...await signatureValue(tx), ...change }))).rejects.toThrow()
  await expect(f.tenant(f.actor, async tx => insert(tx, f.actor, randomUUID(), await signatureValue(tx)))).rejects.toMatchObject({ code: '23505' })
})
function evidence(downloadId: string) {
  return sealPacketDownloadEvidence({purpose:'ue-packet-download-evidence/1',organizationId:f.org,caseKind:'grievance',caseId:f.caseId,
    packetId:packet,packetSha256:sha,recipientUserId:'collaborator',handoffRecordId:handoff,attestationRecordId:signedId,
    attestationSeal:signed.seal,sourceSha256:signed.sourceSha256,downloadedBy:'collaborator',downloadAuditId:downloadId,
    downloadNonce:randomUUID(),archiveSha256:'d'.repeat(64),verifiedAt:new Date().toISOString()},key)
}
async function receiptValue(tx:typeof f.db, proof:ReturnType<typeof evidence>) {
  return sealPacketReceipt({purpose:'ue-packet-recipient-receipt/1',organizationId:f.org,caseKind:'grievance',caseId:f.caseId,
    packetId:packet,packetSha256:sha,recipientUserId:'collaborator',handoffRecordId:handoff,operationId:randomUUID(),
    attestationRecordId:signedId,attestationSeal:signed.seal,receivedBy:'collaborator',receivedAt:await at(tx),
    downloadAuditId:proof.downloadAuditId,archiveSha256:proof.archiveSha256,downloadEvidence:proof},key)
}
it('rejects a recipient receipt without a successful post-sign matching own packet download', async () => {
  await expect(f.tenant('collaborator',async tx=>insert(tx,'collaborator',randomUUID(),await receiptValue(tx,evidence(randomUUID())))))
    .rejects.toThrow('PACKET_NAMED_RECIPIENT_DOWNLOAD_REQUIRED')
})
it('admits only the actual named recipient after their matching download and preserves immutable receipt history', async () => {
  const downloadId = randomUUID(), receiptId = randomUUID(), proof=evidence(downloadId)
  await f.db.query(`INSERT INTO public.audit_logs(id,audit_id,created_at,updated_at,organization_id,user_id,action,resource_type,resource_id,details)
    VALUES($1,gen_random_uuid(),clock_timestamp(),clock_timestamp(),$2,'collaborator','grievance_handoff_packet.download','grievance_handoff_packets',$3,$4)`,
    [downloadId,f.org,packet,{sourcePacketSha256:sha,recipientUserId:'collaborator',archiveSha256:proof.archiveSha256,
      attestationRecordId:signedId,attestationSeal:signed.seal,sourceSha256:signed.sourceSha256,downloadNonce:proof.downloadNonce}])
  await f.audit(f.db,'collaborator','grievance_handoff_packet.download_proof','grievance_handoff_packets',packet,{downloadAuditId:downloadId,evidence:proof})
  await f.tenant('collaborator',async tx=>insert(tx,'collaborator',receiptId,await receiptValue(tx,proof)))
  await expect(f.tenant('collaborator', tx => tx.query('UPDATE public.grievance_representation_records SET payload=$2 WHERE id=$1', [receiptId, {}]))).rejects.toThrow()
  await expect(f.tenant('collaborator', tx => tx.query('DELETE FROM public.grievance_representation_records WHERE id=$1', [receiptId]))).rejects.toThrow()
  await expect(f.db.query('UPDATE public.grievance_representation_records SET payload=$2 WHERE id=$1', [receiptId, {}])).rejects.toThrow('append-only')
})

it('matches retained packet protections and exact0120 source-authorized kind/parent replacements to current ORM geometry',async()=>{
  const config=getTableConfig(grievanceRepresentationRecords),dialect=new PgDialect()
  await f.db.exec('CREATE TEMP TABLE packet_lifecycle_orm (LIKE public.grievance_representation_records INCLUDING DEFAULTS)')
  await f.db.exec('CREATE TEMP TABLE packet_lifecycle_latest (LIKE public.grievance_representation_records INCLUDING DEFAULTS)')
  const currentSource=readFileSync(path.resolve(__dirname,'../migrations-platform/0120_case_disposition_adjudicability.sql'),'utf8')
  const replacements=new Map<string,string>()
  for(const match of currentSource.matchAll(/ALTER TABLE public\.grievance_representation_records ADD CONSTRAINT (grievance_representation_records_(?:record_kind_check|parent_ck)) CHECK\(([^;]+)\);/g))
    replacements.set(match[1],match[2])
  expect([...replacements.keys()].sort()).toEqual(['grievance_representation_records_parent_ck','grievance_representation_records_record_kind_check'])
  for(const [name,condition] of replacements)await f.db.exec(`ALTER TABLE packet_lifecycle_latest ADD CONSTRAINT ${name} CHECK(${condition})`)

  for(const name of ['grievance_representation_records_record_kind_check','grievance_representation_records_parent_ck','ue_packet_lifecycle_payload_ck']){
    const check=config.checks.find(c=>c.name===name)!
    await f.db.exec(`ALTER TABLE packet_lifecycle_orm ADD CONSTRAINT ${name} CHECK (${dialect.sqlToQuery(check.value).sql})`)
    const oracle=replacements.has(name)?'packet_lifecycle_latest':'public.grievance_representation_records'
    const rows=(await f.db.query<{definition:string}>(`SELECT pg_get_constraintdef(oid) definition FROM pg_constraint WHERE conname=$1
      AND conrelid IN($2::regclass,'packet_lifecycle_orm'::regclass) ORDER BY conrelid`,[name,oracle])).rows
    expect(rows).toHaveLength(2);expect(rows[0].definition).toBe(rows[1].definition)
  }
  for(const name of ['ue_packet_lifecycle_operation','ue_packet_attestation_once','ue_packet_receipt_once']){
    const index=config.indexes.find(i=>i.config.name===name)!.config
    expect(index.unique).toBe(true)
    const columns=index.columns.map(c=>{
      if(c instanceof SQL)return `(${dialect.sqlToQuery(c).sql})`
      if(!('name' in c)||typeof c.name!=='string')throw new Error('Incomplete ORM index column')
      return `"${c.name}"`
    }).join(',')
    await f.db.exec(`CREATE UNIQUE INDEX ${name} ON packet_lifecycle_orm (${columns}) WHERE ${dialect.sqlToQuery(index.where!).sql}`)
    const rows=(await f.db.query<{unique:boolean;columns:string[];predicate:string}>(`SELECT i.indisunique AS unique,
      ARRAY(SELECT pg_get_indexdef(i.indexrelid,n,true) FROM generate_series(1,i.indnkeyatts) n) columns,
      pg_get_expr(i.indpred,i.indrelid) predicate FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname=$1
        AND i.indrelid IN('public.grievance_representation_records'::regclass,'packet_lifecycle_orm'::regclass) ORDER BY i.indrelid`,[name])).rows
    expect(rows).toHaveLength(2);expect(rows[0]).toEqual(rows[1])
  }
})
