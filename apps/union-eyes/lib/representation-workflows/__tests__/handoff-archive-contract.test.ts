import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { verifyHandoffArchiveSource } from '../handoff-archive-contract'
import { HANDOFF_PACKET_VERSION, sha256Of } from '../packet-digest'
function source() {
  const id = randomUUID(), grievance = randomUUID(), documentId = randomUUID(), versionId = randomUUID()
  const included = { documentId, versionId, versionNo: 1, contentSha256: 'a'.repeat(64), storageKeySha256: 'b'.repeat(64),
    admission: 'accepted_intake', class: 'union_working', basis: 'kernel' }
  const content = { caseRecord: { id: grievance, status: 'draft' }, timeline: [], deadlines: [], representationRecords: [],
    documents: [{ id: documentId, versionId, versionNo: 1, contentSha256: included.contentSha256,
      storageKeySha256: included.storageKeySha256, admission: included.admission, class: included.class, title: 'Admitted title' }] }
  const manifest = { version: HANDOFF_PACKET_VERSION, packetId: id, grievanceId: grievance, recipientUserId: 'recipient',
    assembledBy: 'assembler', handoffRecordId: null, contentPolicy: { mode: 'limited', artifact: 'admitted_document_reference_manifest',
      recipientCanReadInternal: false, purpose: 'recipient_snapshot' }, documents: { included: [included], withheld: [] },
    sections: Object.entries(content).map(([name, value]) => ({ name, count: Array.isArray(value) ? value.length : 1, sha256: sha256Of(value) })) }
  const packetSha256 = sha256Of({ manifest, content })
  return { id, grievance_id: grievance, recipient_user_id: 'recipient', assembled_by: 'assembler', handoff_record_id: null,
    packet_sha256: packetSha256, manifest: { ...manifest, packetSha256 }, content }
}
function reseal(row: ReturnType<typeof source>) {
  const { packetSha256: _, ...body } = row.manifest
  body.sections = row.manifest.sections = Object.entries(row.content).map(([name, value]) => ({ name,
    count: Array.isArray(value) ? value.length : 1, sha256: sha256Of(value) }))
  row.packet_sha256 = row.manifest.packetSha256 = sha256Of({ manifest: body, content: row.content })
  return row
}
it('verifies the actual packet digest and complete admitted document tuple without modifying the source', () => {
  const row = source(), before = structuredClone(row)
  expect(verifyHandoffArchiveSource(row).manifest.packetId).toBe(row.id)
  expect(row).toEqual(before)
})
it('rejects a modified snapshot and row-to-manifest identity mismatch', () => {
  const changed = source(); changed.content.caseRecord.status = 'changed'
  expect(() => verifyHandoffArchiveSource(changed)).toThrow('digest')
  for (const key of ['id', 'grievance_id', 'recipient_user_id', 'assembled_by', 'handoff_record_id', 'packet_sha256'] as const) {
    const row = source(); Object.assign(row, { [key]: randomUUID() })
    expect(() => verifyHandoffArchiveSource(row)).toThrow()
  }
})
it('rejects contradictory document counts, duplicate identities and reference substitutions even with a matching packet hash', () => {
  const replaced = source(); replaced.content.documents[0].versionId = randomUUID()
  expect(() => verifyHandoffArchiveSource(reseal(replaced))).toThrow('admitted reference')
  const repeated = source(); repeated.manifest.documents.included.push(repeated.manifest.documents.included[0])
  expect(() => verifyHandoffArchiveSource(reseal(repeated))).toThrow('census')
})
it('rejects internal case fields in a limited packet even if the stored digest was recomputed', () => {
  const row = source(); Object.assign(row.content.caseRecord, { description: 'Must not disclose internal narrative' })
  expect(() => verifyHandoffArchiveSource(reseal(row))).toThrow('internal case')
})
it('rejects a mismatched section digest even if the outer packet digest matches', () => {
  const row = source(); row.manifest.sections[0].sha256 = '0'.repeat(64)
  const { packetSha256: _, ...manifest } = row.manifest
  row.packet_sha256 = row.manifest.packetSha256 = sha256Of({ manifest, content: row.content })
  expect(() => verifyHandoffArchiveSource(row)).toThrow('section differs')
})
