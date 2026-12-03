/** Native source-shape and invariant proof, using owner-declared synthetic rows.
 * Actual authenticated member submission/byte scanning is a separate journey proof. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import pg from 'pg'
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { DOCUMENT_ADMISSION_GUARDS } from '../auth/document-admission-guards'
import { inspectPhysicalGuards, planPhysicalGuards } from '../auth/physical-guard-catalog'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { requireNativeSourceIndex } from './native-index-contract'

const root = path.resolve(import.meta.dirname, '../../../..')
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
describe('current canonical document admission source invariants', () => {
  const ORG = randomUUID(), OTHER = randomUUID(), DOC = randomUUID(), VERSION = randomUUID(), INTAKE = randomUUID()
  const ACTOR = 'source:' + randomUUID(), REVIEWER = 'review:' + randomUUID(), HASH = sha('source bytes')
  let db: pg.Client
  const document = async (id: string, type: string | null = null) => db.query(`INSERT INTO documents
    (id,created_at,updated_at,organization_id,name,file_url,file_type,uploaded_by,uploaded_at,status,privacy_label,access_level,contains_pii,contains_medical_sensitive,contains_legal_privilege,is_confidential,document_type)
    VALUES($1,now(),now(),$2,'Synthetic source','https://example.test/source.pdf','pdf',$3,now(),'active','case_restricted','standard',false,false,false,false,$4)`, [id, ORG, ACTOR, type])
  beforeAll(async () => {
    assert.ok(process.env.UE_AUTHORITY_COMBINED_URL, 'An owned prepared native clone is required; no skip/fallback')
    db = new pg.Client({ connectionString: process.env.UE_AUTHORITY_COMBINED_URL }); await db.connect()
    const contract = DOCUMENT_ADMISSION_GUARDS[0]
    expect(planPhysicalGuards(contract, await inspectPhysicalGuards(contract, async statement => (await db.query(statement)).rows)).statements).toEqual([])
    for (const org of [ORG, OTHER]) await db.query(`INSERT INTO organizations
      (id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
      VALUES($1,'Synthetic source',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`, [org, 'source-' + org])
    await seedDeclaredCanonicalActor(db, ACTOR, ORG, 'admin')
    await seedDeclaredCanonicalActor(db, REVIEWER, ORG, 'admin')
    await document(DOC)
    await db.query(`INSERT INTO document_versions(id,organization_id,document_id,version_no,storage_key,content_hash,uploaded_by,uploaded_at)
      VALUES($1,$2,$3,1,$4,$5,$6,now())`, [VERSION, ORG, DOC, 'documents/' + ORG + '/source.pdf', HASH, ACTOR])
  }, 120_000)
  afterAll(async () => { await db?.end() })

  it('installs all exact source functions and attachments without application execute grants', async () => {
    const contract = DOCUMENT_ADMISSION_GUARDS[0]
    expect(contract.functions).toHaveLength(10); expect(contract.triggers).toHaveLength(9)
    const grants = (await db.query(`SELECT p.proname,has_function_privilege('union_eyes_runtime',p.oid,'EXECUTE') AS runtime,
      has_function_privilege('union_eyes_system',p.oid,'EXECUTE') AS system,has_function_privilege('public',p.oid,'EXECUTE') AS public
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=ANY($1::text[])`, [contract.functions.map(fn => fn.name)])).rows
    expect(grants).toHaveLength(10)
    expect(grants.every(row => !row.runtime && !row.system && !row.public)).toBe(true)
  })
  it('retains the complete released and new validated CHECK family', async () => {
    const source = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0022_document_intake_and_transcription.sql'), 'utf8')
    const expected = [...source.matchAll(/CONSTRAINT (document_(?:intakes|transcript_revisions|transcript_publications)_\w+) CHECK/g)].map(match => match[1])
    expected.push('document_intakes_matter_ck', 'document_intakes_member_submission_purpose_ck')
    expect(new Set(expected).size).toBe(24)
    const actual = (await db.query(`SELECT conname,convalidated FROM pg_constraint WHERE contype='c' AND conrelid=ANY(ARRAY[
      'public.document_intakes'::regclass,'public.document_transcript_revisions'::regclass,'public.document_transcript_publications'::regclass])`)).rows
    expect(actual.filter(row => expected.includes(row.conname)).map(row => row.conname).sort()).toEqual(expected.sort())
    expect(actual.filter(row => expected.includes(row.conname)).every(row => row.convalidated)).toBe(true)
  })
  it('retains every released exact index intent across canonical and preserving names', async () => {
    const source = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0022_document_intake_and_transcription.sql'), 'utf8')
    const expected = [...source.matchAll(/CREATE (UNIQUE )?INDEX IF NOT EXISTS (\w+) ON public\.(\w+) \(([^)]+)\)(?: WHERE ([^;]+))?;/g)]
      .map(match => ({ table: match[3], unique: Boolean(match[1]), keys: match[4].split(',').map(key => key.trim()), predicate: match[5] ?? null }))
    expect(expected).toHaveLength(8)
    for (const index of expected) await requireNativeSourceIndex(db,index)
  })
  it('enforces intake source identity, exact version binding, immutable matter and no deletion', async () => {
    const key = `documents/${ORG}/intake/${INTAKE}/source.pdf`
    await db.query(`INSERT INTO document_intakes(id,organization_id,principal_user_id,operation,storage_key,original_filename,mime_type,size_bytes,content_hash,status,object_state,created_at,expires_at,deletion_attempts)
      VALUES($1,$2,$3,'create_document',$4,'source.pdf','application/pdf',12,$5,'open','present',now(),now()+interval '1 hour',0)`, [INTAKE, ORG, ACTOR, key, HASH])
    await expect(db.query('UPDATE document_intakes SET content_hash=$2 WHERE id=$1', [INTAKE, sha('changed')])).rejects.toThrow('immutable')
    await expect(db.query(`UPDATE document_intakes SET matter_type='arbitrary',matter_id=$2 WHERE id=$1`, [INTAKE, randomUUID()])).rejects.toThrow('the matter of an intake cannot change')
    await expect(db.query(`UPDATE document_intakes SET status='accepted',object_state='attached',accepted_at=now(),accepted_document_id=$2,accepted_version_id=$3 WHERE id=$1`, [INTAKE, DOC, VERSION])).rejects.toThrow('version that holds its object')
    await expect(db.query('DELETE FROM document_intakes WHERE id=$1', [INTAKE])).rejects.toThrow('never deleted')
  })
  it('keeps transcript versions contiguous, independently reviewed and append-only', async () => {
    const revision = (number: number, state: string, author: string, reviewer: string | null = null) => db.query(`INSERT INTO document_transcript_revisions
      (id,organization_id,document_id,version_id,revision_no,base_revision_no,state,text,text_hash,source_content_hash,classification,engine,engine_version,confidence,authored_by,reviewed_by,reviewed_at,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'transcript',$8,$9,'case_restricted',$10,$11,$12,$13,$14,$15,now())`, [randomUUID(), ORG, DOC, VERSION, number, number === 1 ? null : number - 1, state, sha('transcript'), HASH, number === 1 ? 'synthetic' : null, number === 1 ? 'v1' : null, number === 1 ? 99 : null, author, reviewer, reviewer ? new Date() : null])
    await revision(1, 'machine_extraction', ACTOR)
    await expect(revision(3, 'human_draft', ACTOR)).rejects.toThrow('contiguous')
    await revision(2, 'human_draft', ACTOR)
    await expect(revision(3, 'human_reviewed', ACTOR, ACTOR)).rejects.toThrow('own author')
    await revision(3, 'human_reviewed', REVIEWER, REVIEWER)
    await expect(db.query('UPDATE document_transcript_revisions SET text=$2 WHERE document_id=$1', [DOC, 'changed'])).rejects.toThrow('append-only')
    await expect(db.query('DELETE FROM document_transcript_revisions WHERE document_id=$1', [DOC])).rejects.toThrow('append-only')
    const publish = (number: number) => db.query(`INSERT INTO document_transcript_publications(id,organization_id,document_id,version_id,revision_no,text_hash,published_by,published_at,purpose)
      VALUES($1,$2,$3,$4,$5,$6,$7,now(),'synthetic source proof')`, [randomUUID(), ORG, DOC, VERSION, number, sha('transcript'), REVIEWER])
    await expect(publish(2)).rejects.toThrow('human-reviewed')
    await publish(3)
    await expect(db.query('DELETE FROM document_transcript_publications WHERE document_id=$1', [DOC])).rejects.toThrow('append-only')
    await expect(db.query('UPDATE document_transcript_publications SET purpose=$2 WHERE document_id=$1', [DOC, 'replaced'])).rejects.toThrow('append-only')
  })
  it('refuses reserved originals without atomic accepted genesis and later promotion', async () => {
    const forged = randomUUID()
    await expect(document(forged, 'member_submission')).rejects.toThrow('MEMBER_SUBMISSION_ACCEPTED_INTAKE_REQUIRED')
    expect((await db.query('SELECT id FROM documents WHERE id=$1', [forged])).rowCount).toBe(0)
    await expect(db.query(`UPDATE documents SET document_type='member_submission' WHERE id=$1`, [DOC])).rejects.toThrow('MEMBER_SUBMISSION_ORIGINAL_RETAINED')
    expect((await db.query('SELECT document_type FROM documents WHERE id=$1', [DOC])).rows[0].document_type).toBeNull()
  })
  it('refuses cross-tenant child sources even to an owner declaring fixture rows', async () => {
    await expect(db.query(`INSERT INTO document_versions(id,organization_id,document_id,version_no,storage_key,content_hash,uploaded_by,uploaded_at)
      VALUES($1,$2,$3,2,'synthetic/forged',$4,$5,now())`, [randomUUID(), OTHER, DOC, HASH, ACTOR])).rejects.toThrow('DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED')
    await expect(db.query(`INSERT INTO document_links(id,organization_id,document_id,linked_entity_type,linked_entity_id,linked_by,linked_at)
      VALUES($1,$2,$3,'case',$4,$5,now())`, [randomUUID(), OTHER, DOC, randomUUID(), ACTOR])).rejects.toThrow('DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED')
  })
})
