/** Validate the stored immutable packet before using it as an archive source. */
import { z } from 'zod'
import { HANDOFF_PACKET_VERSION, sha256Of } from './packet-digest'
import { HANDOFF_MAX_DOCUMENTS } from './handoff-archive-format'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const document = z.object({ documentId: z.string().uuid(), versionId: z.string().uuid(),
  versionNo: z.number().int().positive(), contentSha256: hash, storageKeySha256: hash,
  admission: z.enum(['member_submission', 'staff_evidence', 'imported', 'accepted_intake']),
  class: z.string(), basis: z.enum(['kernel', 'document_grant']) }).strict()
const manifest = z.object({ version: z.literal(HANDOFF_PACKET_VERSION), packetId: z.string().uuid(),
  grievanceId: z.string().uuid(), recipientUserId: z.string().min(1), assembledBy: z.string().min(1),
  handoffRecordId: z.string().uuid().nullable(), packetSha256: hash,
  contentPolicy: z.object({ mode: z.enum(['internal', 'limited']), artifact: z.literal('admitted_document_reference_manifest'),
    recipientCanReadInternal: z.boolean(), purpose: z.enum(['final_level_handoff', 'recipient_snapshot']) }).strict(),
  documents: z.object({ included: z.array(document).max(HANDOFF_MAX_DOCUMENTS), withheld: z.array(z.unknown()) }),
  sections: z.array(z.object({ name: z.enum(['caseRecord', 'timeline', 'deadlines', 'representationRecords', 'documents']),
    count: z.number().int().nonnegative(), sha256: hash }).strict()).length(5),
}).passthrough()
const content = z.object({ caseRecord: z.record(z.string(), z.unknown()), timeline: z.array(z.unknown()),
  deadlines: z.array(z.unknown()), representationRecords: z.array(z.unknown()),
  documents: z.array(z.record(z.string(), z.unknown())).max(HANDOFF_MAX_DOCUMENTS) }).strict()

export function verifyHandoffArchiveSource(row: { id: string; grievance_id: string; recipient_user_id: string;
  assembled_by: string; handoff_record_id: string | null; packet_sha256: string; manifest: unknown; content: unknown }) {
  const parsed = manifest.parse(row.manifest), snapshot = content.parse(row.content)
  const { packetSha256, ...body } = parsed
  if (packetSha256 !== row.packet_sha256 || sha256Of({ manifest: body, content: snapshot }) !== packetSha256
    || parsed.packetId !== row.id || parsed.grievanceId !== row.grievance_id
    || parsed.recipientUserId !== row.recipient_user_id || parsed.assembledBy !== row.assembled_by
    || parsed.handoffRecordId !== row.handoff_record_id || snapshot.caseRecord.id !== row.grievance_id
    || parsed.contentPolicy.recipientCanReadInternal !== (parsed.contentPolicy.mode === 'internal')
    || parsed.handoffRecordId && parsed.contentPolicy.mode !== 'internal'
    || parsed.contentPolicy.purpose !== (parsed.handoffRecordId ? 'final_level_handoff' : 'recipient_snapshot'))
    throw new Error('Handoff packet source identity or digest does not match')
  const ids = new Set(parsed.documents.included.map(value => value.documentId))
  if (new Set(parsed.sections.map(section => section.name)).size !== 5) throw new Error('Handoff packet section census is contradictory')
  for (const section of parsed.sections) {
    const value = snapshot[section.name]
    if (section.sha256 !== sha256Of(value) || section.count !== (Array.isArray(value) ? value.length : 1))
      throw new Error('Handoff packet section differs from its content')
  }
  if (ids.size !== parsed.documents.included.length || snapshot.documents.length !== ids.size)
    throw new Error('Handoff packet document census is contradictory')
  for (const item of snapshot.documents) {
    const source = parsed.documents.included.find(value => value.documentId === item.id)
    if (!source || source.versionId !== item.versionId || source.versionNo !== item.versionNo
      || source.contentSha256 !== item.contentSha256 || source.storageKeySha256 !== item.storageKeySha256
      || source.admission !== item.admission || source.class !== item.class)
      throw new Error('Handoff packet snapshot document differs from its admitted reference')
  }
  if (new Set(snapshot.documents.map(value => value.id)).size !== ids.size)
    throw new Error('Handoff packet snapshot repeats a document')
  if (parsed.contentPolicy.mode === 'limited' && (snapshot.timeline.length || snapshot.deadlines.length
    || snapshot.representationRecords.length || Object.keys(snapshot.caseRecord).some(key =>
      !['id', 'grievance_number', 'type', 'status'].includes(key))))
    throw new Error('Limited handoff packet contains internal case sections')
  return { manifest: parsed, content: snapshot }
}

/** Only the fixed source-owned lifecycle projection supplies this non-content
 * evidence. No HTTP command accepts these values as an authority claim. */
const integrityProof = z.object({validShape:z.literal(true),limitedSafe:z.boolean(),caseRecordId:z.string().uuid(),
 packetSha256:hash,sourceSha256:hash,
 sections:z.array(z.object({name:z.enum(['caseRecord','timeline','deadlines','representationRecords','documents']),count:z.number().int().nonnegative(),sha256:hash}).strict()).length(5),
 documents:z.array(document.omit({basis:true})).max(HANDOFF_MAX_DOCUMENTS)}).strict()
export function verifyHandoffPacketIntegrityProjection(row:{id:string;grievance_id:string;recipient_user_id:string;assembled_by:string;
 handoff_record_id:string|null;packet_sha256:string;manifest:unknown;content_proof:unknown}){
 const parsed=manifest.parse(row.manifest),proof=integrityProof.parse(row.content_proof)
 if(parsed.packetSha256!==row.packet_sha256||proof.packetSha256!==row.packet_sha256
  ||parsed.packetId!==row.id||parsed.grievanceId!==row.grievance_id||proof.caseRecordId!==row.grievance_id
  ||parsed.recipientUserId!==row.recipient_user_id||parsed.assembledBy!==row.assembled_by||parsed.handoffRecordId!==row.handoff_record_id
  ||parsed.contentPolicy.recipientCanReadInternal!==(parsed.contentPolicy.mode==='internal')
  ||parsed.handoffRecordId&&parsed.contentPolicy.mode!=='internal'
  ||parsed.contentPolicy.purpose!==(parsed.handoffRecordId?'final_level_handoff':'recipient_snapshot'))
  throw new Error('Handoff packet source identity or digest does not match')
 if(new Set(parsed.sections.map(s=>s.name)).size!==5||new Set(proof.sections.map(s=>s.name)).size!==5)
  throw new Error('Handoff packet section census is contradictory')
 for(const expected of parsed.sections){const actual=proof.sections.find(s=>s.name===expected.name)
  if(!actual||actual.count!==expected.count||actual.sha256!==expected.sha256)throw new Error('Handoff packet section differs from its content')}
 const ids=new Set(parsed.documents.included.map(d=>d.documentId))
 if(ids.size!==parsed.documents.included.length||proof.documents.length!==ids.size||new Set(proof.documents.map(d=>d.documentId)).size!==ids.size)
  throw new Error('Handoff packet document census is contradictory')
 for(const actual of proof.documents){const expected=parsed.documents.included.find(d=>d.documentId===actual.documentId)
  if(!expected||expected.versionId!==actual.versionId||expected.versionNo!==actual.versionNo||expected.contentSha256!==actual.contentSha256
   ||expected.storageKeySha256!==actual.storageKeySha256||expected.admission!==actual.admission||expected.class!==actual.class)
   throw new Error('Handoff packet snapshot document differs from its admitted reference')}
 if(parsed.contentPolicy.mode==='limited'&&!proof.limitedSafe)throw new Error('Limited handoff packet contains internal case sections')
 return {manifest:parsed,sourceSha256:proof.sourceSha256}
}
