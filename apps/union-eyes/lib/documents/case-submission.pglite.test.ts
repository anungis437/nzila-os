/** Service transaction/byte boundary on real table declarations. Policy/scanner are explicit ports;
 * canonical authority and0105 physical genesis/retention require the separate actual native proof. */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import type { TableDatabase } from '@/app/api/__tests__/support/pglite-tables'
import type { RLSTx } from '@/lib/db/with-rls-context'
import type { CanonicalAuditEntry } from '@/lib/audit/canonical-audit-chain'
const state = vi.hoisted(() => ({ db: null as TableDatabase['db'] | null, denied: false, failAudit: false, failPut: false, scan: 'clean', stageObserved: false, actor: 'member-subject' }))
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: async (_scope: unknown, fn: (tx: RLSTx) => Promise<unknown>) => {
  if (!state.db) throw new Error('Explicit component database required')
  return state.db.transaction(async tx => { await tx.execute(sql`SELECT set_config('app.current_user_id',${state.actor},true)`); return fn(tx as unknown as RLSTx) })
} }))
vi.mock('@/lib/authority/store/route-adapter', async original => ({
  ...(await original<typeof import('@/lib/authority/store/route-adapter')>()),
  decideCase: async (_tx: unknown, request: { action: string }) => ({ effect: state.denied || request.action === 'case:upload_evidence' ? 'deny' : 'allow' }),
}))
vi.mock('@/lib/authority/store/enforce', () => ({ enforceDocumentRead: async () => ({ effect: state.denied ? 'deny' : 'allow' }) }))
vi.mock('@/lib/documents/intake-storage', () => ({ blobIntakeStorage: {} }))
vi.mock('@/lib/security/clamav', () => ({ scanBufferWithClamAV: vi.fn() }))
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: async (tx: RLSTx, entry: CanonicalAuditEntry) => {
  await tx.execute(sql`INSERT INTO component_audits(action,details) VALUES(${entry.action},${JSON.stringify(entry.details)}::jsonb)`)
  if (state.failAudit && entry.action === 'document.case_submission.accept') throw new Error('controlled mandatory submission audit failure')
} }))
import { claims } from '@/db/schema/claims-schema'
import { documents, documentVersions, documentLinks, documentIntakes } from '@/db/schema/documents-schema'
import { openCaseSubmissionIntake, acceptCaseSubmissionIntake } from './case-submission'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { loadCaseSubmissionSource } from './case-submission-source'
import { AcceptCaseSubmission } from './case-submission-contract'
const ORG = '11111111-1111-4111-8111-111111111111', FOREIGN = '22222222-2222-4222-8222-222222222222'
const CASE = '33333333-3333-4333-8333-333333333333', INTERNAL = '44444444-4444-4444-8444-444444444444'
const actor = { organizationId: ORG, userId: 'member-subject' }
const bytes = Buffer.from('Synthetic original subject evidence, no legal facts asserted.')
const objects = new Map<string, Buffer>()
let database: TableDatabase
const dependencies = () => ({ storage: {
  put: vi.fn(async (key: string, value: Buffer) => {
    const row = (await database.pg.query('SELECT id FROM document_intakes WHERE storage_key=$1', [key])).rows
    state.stageObserved = row.length === 1
    if (state.failPut) throw new Error('controlled storage outage')
    if (objects.has(key)) throw new Error('create-only object key')
    objects.set(key, Buffer.from(value))
  }),
  read: vi.fn(async (key: string, max: number) => { const value = objects.get(key); if (!value) throw new Error('missing owned bytes'); if (value.length > max) { const error = new Error('too large'); error.name = 'BlobTooLargeError'; throw error } return Buffer.from(value) }),
  remove: vi.fn(async (key: string) => { objects.delete(key) }),
}, scan: vi.fn(async () => ({ status: state.scan as 'clean' | 'infected' | 'unavailable', engine: 'clamav' as const, scannedAt: new Date().toISOString() })) })
async function staged(deps = dependencies()) {
  const opened = await openCaseSubmissionIntake(actor, CASE, { filename: 'original.txt', mimeType: 'text/plain', bytes }, deps)
  if (!opened.ok) throw new Error('Fixture staging failed')
  return { intakeId: opened.intake.intakeId, deps }
}
beforeAll(async () => {
  const { createTableDatabase } = await import('@/app/api/__tests__/support/pglite-tables')
  database = await createTableDatabase([claims, documents, documentVersions, documentLinks, documentIntakes], [
    'CREATE TABLE grievances(id uuid,organization_id uuid,status text,cba_id uuid,employer_id uuid)',
    'CREATE TABLE component_audits(action text,details jsonb)',
  ]); state.db = database.db
})
afterAll(async () => database.pg.close())
beforeEach(async () => {
  state.denied = false; state.failAudit = false; state.failPut = false; state.scan = 'clean'; state.stageObserved = false; state.actor = actor.userId; objects.clear()
  await database.pg.exec('TRUNCATE document_links,document_intakes,document_versions,documents,claims,grievances,component_audits')
  await database.db.insert(claims).values({ id: INTERNAL, claimId: CASE, organizationId: ORG, memberId: actor.userId, attachments: [] })
})
describe('case subject submission admission transaction', () => {
  it('commits the issued intake before storage, derives one exact clean document/version/link and replays without another document', async () => {
    const { intakeId, deps } = await staged()
    expect(state.stageObserved).toBe(true)
    const result = await acceptCaseSubmissionIntake(actor, CASE, intakeId, deps)
    expect(result).toMatchObject({ replay: false, attachment: { retained: true, uploadedBy: actor.userId } })
    const source = await database.db.transaction(tx => loadCaseSubmissionSource(drizzleExecutor(tx as unknown as RLSTx), ORG, result.attachment.documentId))
    expect(source).toMatchObject({ caseId: CASE, principalUserId: actor.userId, contentHash: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect((await database.pg.query('SELECT privacy_label,document_type,uploaded_by FROM documents')).rows).toEqual([{ privacy_label: 'case_restricted', document_type: 'member_submission', uploaded_by: actor.userId }])
    const replay = await acceptCaseSubmissionIntake(actor, CASE, intakeId, deps)
    expect(replay).toEqual({ attachment: result.attachment, replay: true })
    expect((await database.pg.query('SELECT id FROM documents')).rows).toHaveLength(1)
    expect((await database.pg.query('SELECT status,object_state FROM document_intakes')).rows).toEqual([{ status: 'accepted', object_state: 'attached' }])
    expect(deps.scan).toHaveBeenCalledTimes(1)
  })
  it.each([{ userId: 'another-member', organizationId: ORG }, { userId: actor.userId, organizationId: FOREIGN }])('hides another principal/tenant intake even if a policy seam says allow', async other => {
    const { intakeId, deps } = await staged(); state.actor = other.userId
    await expect(acceptCaseSubmissionIntake(other, CASE, intakeId, deps)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect((await database.pg.query('SELECT id FROM documents')).rows).toHaveLength(0)
  })
  it('refuses an internal key or different public source without accepting the staged object', async () => {
    const { intakeId, deps } = await staged()
    await expect(acceptCaseSubmissionIntake(actor, INTERNAL, intakeId, deps)).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(acceptCaseSubmissionIntake(actor, randomUUID(), intakeId, deps)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await database.pg.query('SELECT status FROM document_intakes')).rows[0].status).toBe('open')
  })
  it('refuses final revoked authority while retaining the existing case and unaccepted staged row', async () => {
    const { intakeId, deps } = await staged(); state.denied = true
    await expect(acceptCaseSubmissionIntake(actor, CASE, intakeId, deps)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect((await database.pg.query('SELECT id FROM documents')).rows).toHaveLength(0)
    expect((await database.pg.query('SELECT id FROM claims')).rows).toHaveLength(1)
  })
  it('rolls back document/version/link/acceptance/projection and audits after a mandatory postappend failure', async () => {
    const { intakeId, deps } = await staged(); state.failAudit = true
    await expect(acceptCaseSubmissionIntake(actor, CASE, intakeId, deps)).rejects.toThrow('controlled mandatory submission audit failure')
    for (const table of ['documents', 'document_versions', 'document_links']) expect((await database.pg.query(`SELECT id FROM ${table}`)).rows).toHaveLength(0)
    expect((await database.pg.query('SELECT status FROM document_intakes')).rows[0].status).toBe('open')
    expect((await database.pg.query('SELECT attachments FROM claims')).rows[0].attachments).toEqual([])
    expect((await database.pg.query("SELECT action FROM component_audits WHERE action IN('document.intake.accept','document.case_submission.accept')")).rows).toHaveLength(0)
  })
  it.each(['infected', 'unavailable'])('does not accept bytes when the actual scanner port reports %s', async status => {
    const { intakeId, deps } = await staged(); state.scan = status
    await expect(acceptCaseSubmissionIntake(actor, CASE, intakeId, deps)).rejects.toMatchObject({ code: status === 'infected' ? 'VALIDATION_ERROR' : 'SERVICE_UNAVAILABLE' })
    expect((await database.pg.query('SELECT id FROM documents')).rows).toHaveLength(0)
  })
  it('refuses changed bytes and a failed object store without accepting or deleting a live case', async () => {
    const { intakeId, deps } = await staged(); const key = (await database.pg.query<{ storage_key: string }>('SELECT storage_key FROM document_intakes')).rows[0].storage_key
    objects.set(key, Buffer.from('changed original'))
    await expect(acceptCaseSubmissionIntake(actor, CASE, intakeId, deps)).rejects.toMatchObject({ code: 'CONFLICT' })
    state.failPut = true
    const failed = await openCaseSubmissionIntake(actor, CASE, { filename: 'failed.txt', mimeType: 'text/plain', bytes }, dependencies())
    expect(failed.ok).toBe(false); expect((await database.pg.query('SELECT id FROM documents')).rows).toHaveLength(0)
    expect((await database.pg.query('SELECT id FROM claims')).rows).toHaveLength(1)
  })
  it.each(['privacyLabel', 'uploadedBy', 'metadata', 'fileUrl', 'storageKey', 'contentHash'])('rejects a mixed intake-plus-%s acceptance body', field => {
    expect(AcceptCaseSubmission.safeParse({ intakeId: randomUUID(), [field]: 'client assertion' }).success).toBe(false)
  })
})
