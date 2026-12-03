// Real SQL fact loading; case authorization remains the canonical kernel's separate responsibility.
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { loadDocument } from './resources'
import type { SqlExecutor } from './executor'

const org = randomUUID(), otherOrg = randomUUID(), documentId = randomUUID(), caseId = randomUUID()
let pg: PGlite
let exec: SqlExecutor
beforeAll(async () => {
  pg = new PGlite()
  exec = { query: (text: string, params: unknown[] = []) => pg.query(text, params) } as SqlExecutor
  await pg.exec(`CREATE TABLE documents(id uuid, organization_id uuid, uploaded_by text, privacy_label text,
    contains_legal_privilege boolean, contains_medical_sensitive boolean, medical_sensitive boolean,
    disciplinary_sensitive boolean, member_pii boolean);
    CREATE TABLE document_links(document_id uuid, organization_id uuid, linked_entity_type text, linked_entity_id uuid, linked_by text);
    CREATE TABLE claims(claim_id uuid, organization_id uuid);
    CREATE TABLE grievances(id uuid, organization_id uuid);
    CREATE TABLE document_versions(id uuid, organization_id uuid, document_id uuid, uploaded_by text, version_no int,
      storage_key text, content_hash text, metadata jsonb, uploaded_at timestamp);
    CREATE TABLE document_intakes(id uuid, organization_id uuid, principal_user_id text, matter_type text, matter_id uuid,
      storage_key text, content_hash text, size_bytes bigint, mime_type text, original_filename text,
      accepted_document_id uuid, accepted_version_id uuid, status text, object_state text);`)
})
afterAll(async () => { await pg.close() })
beforeEach(async () => {
  await pg.exec('DELETE FROM document_links; DELETE FROM documents; DELETE FROM claims; DELETE FROM grievances;')
  await pg.query(`INSERT INTO documents(id,organization_id,uploaded_by,privacy_label) VALUES($1,$2,'member','team_confidential')`, [documentId, org])
})
const link = (type: string, id: string, organizationId = org) =>
  pg.query('INSERT INTO document_links(document_id,organization_id,linked_entity_type,linked_entity_id) VALUES($1,$2,$3,$4)', [documentId, organizationId, type, id])
const parent = (type: string, id: string) => type === 'case'
  ? pg.query('INSERT INTO claims(claim_id,organization_id) VALUES($1,$2)', [id, org])
  : pg.query('INSERT INTO grievances(id,organization_id) VALUES($1,$2)', [id, org])

describe('canonical document case-link facts', () => {
  it.each(['case', 'grievance'])('loads the %s spelling against its own typed case model with exact tenant and unchanged classification', async linkType => {
    await parent(linkType, caseId)
    await link(linkType, caseId)
    expect(await loadDocument(exec, org, documentId)).toMatchObject({ organizationId: org, caseIds: [caseId], label: 'team_confidential', privileged: false })
    expect(await loadDocument(exec, otherOrg, documentId)).toBeNull()
  })

  it.each(['case', 'grievance'])('refuses a %s link whose typed parent is missing in this organization', async linkType => {
    await link(linkType, caseId)
    await expect(loadDocument(exec, org, documentId)).rejects.toThrow(/typed document parent/)
  })

  it('never arbitrarily selects among duplicate spellings or two distinct cases: an ambiguous link set is refused', async () => {
    await parent('case', caseId)
    await parent('grievance', caseId)
    for (const type of ['case', 'grievance']) await link(type, caseId)
    await expect(loadDocument(exec, org, documentId)).rejects.toThrow(/one unambiguous original link/)
    await pg.exec('DELETE FROM document_links')
    const anotherCase = randomUUID()
    await parent('case', anotherCase)
    await link('case', caseId)
    await link('case', anotherCase)
    await expect(loadDocument(exec, org, documentId)).rejects.toThrow(/one unambiguous original link/)
  })

  it('cannot derive a case from a cross-tenant, unknown or non-case link', async () => {
    await pg.query("INSERT INTO document_links(document_id,organization_id,linked_entity_type,linked_entity_id) VALUES($1,$2,'case',$3),($1,$4,'unknown',$3),($1,$4,'member',$3)", [documentId, otherOrg, caseId, org])
    expect((await loadDocument(exec, org, documentId))?.caseIds).toEqual([])
  })
})
