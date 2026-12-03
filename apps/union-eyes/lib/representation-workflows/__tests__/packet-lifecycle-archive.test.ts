/** Actual ZIP/envelope construction with controlled signed fixtures; no DB authority or delivery qualification. */
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { buildHandoffArchive, type HandoffArchiveContext } from '../handoff-archive-format'
import { verifySeal } from '@/lib/evidence-export'
import { sha256Of, HANDOFF_PACKET_VERSION } from '../packet-digest'
import { packetSourceFingerprint } from '../packet-lifecycle-source'
import { sealPacketAttestation, sealPacketReceipt, sealPacketDownloadEvidence } from '../packet-lifecycle-seal'
import { packetScope, packetSignatureId } from './packet-lifecycle-fixtures'
const key = 'controlled-packet-contract-fixture-key-32'
beforeEach(() => vi.stubEnv('EVIDENCE_SEAL_KEY', key))
afterEach(() => vi.unstubAllEnvs())
function fixture(received = false) {
  const handoffRecordId=randomUUID(), content={caseRecord:{id:packetScope.caseId},timeline:[],deadlines:[],representationRecords:[],documents:[]}
  const body={version:HANDOFF_PACKET_VERSION as typeof HANDOFF_PACKET_VERSION,packetId:packetScope.packetId,grievanceId:packetScope.caseId,recipientUserId:'recipient',
    assembledBy:'executive',handoffRecordId,contentPolicy:{mode:'internal' as const,artifact:'admitted_document_reference_manifest' as const,
      recipientCanReadInternal:true,purpose:'final_level_handoff' as const},
    documents:{included:[],withheld:[{internalReference:'withheld-source-only'}]},
    sections:(Object.keys(content) as (keyof typeof content)[]).map(name=>({name,count:name==='caseRecord'?1:0,sha256:sha256Of(content[name])}))}
  const manifest={...body,packetSha256:sha256Of({manifest:body,content})}
  const attestation={recordId:randomUUID(),value:sealPacketAttestation({purpose:'ue-packet-executive-attestation/1',...packetScope,
    caseKind:'grievance',packetSha256:manifest.packetSha256,recipientUserId:'recipient',handoffRecordId,operationId:randomUUID(),
    sourceSha256:packetSourceFingerprint({manifest,content}),signedBy:'executive',executiveOffice:'president',signedAt:'2026-11-30T06:00:00.000Z',
    signatureId:packetSignatureId,imageHash:'c'.repeat(64),displayName:'Synthetic Executive',displayTitle:null},key)}
  const proof=sealPacketDownloadEvidence({purpose:'ue-packet-download-evidence/1',...packetScope,caseKind:'grievance',
    packetSha256:manifest.packetSha256,recipientUserId:'recipient',handoffRecordId,attestationRecordId:attestation.recordId,
    attestationSeal:attestation.value.seal,sourceSha256:attestation.value.sourceSha256,downloadedBy:'recipient',downloadAuditId:randomUUID(),
    downloadNonce:randomUUID(),archiveSha256:'d'.repeat(64),verifiedAt:'2026-11-30T06:04:00.000Z'},key)
  const receipt=received?{recordId:randomUUID(),value:sealPacketReceipt({purpose:'ue-packet-recipient-receipt/1',...packetScope,
    caseKind:'grievance',packetSha256:manifest.packetSha256,recipientUserId:'recipient',handoffRecordId,operationId:randomUUID(),
    attestationRecordId:attestation.recordId,attestationSeal:attestation.value.seal,receivedBy:'recipient',receivedAt:'2026-11-30T06:05:00.000Z',
    downloadAuditId:proof.downloadAuditId,archiveSha256:proof.archiveSha256,downloadEvidence:proof},key)}:undefined
  const context: HandoffArchiveContext={organizationId:packetScope.organizationId,grievanceId:packetScope.caseId,packetId:packetScope.packetId,
    sourcePacketSha256:manifest.packetSha256,recipientUserId:'recipient',exportedBy:'recipient',contentMode:'internal',handoffRecordId,content,
    lifecycle:{sourceManifest:manifest,attestation,...(receipt?{receipt}:{})}}
  return {context,attestation,receipt}
}
async function pack(context:HandoffArchiveContext){
  const archive=await buildHandoffArchive(context,[]),zip=await JSZip.loadAsync(archive.bytes,{checkCRC32:true})
  return JSON.parse(await zip.file('evidence-pack.json')!.async('string'))
}
it('includes the verified app attestation in the same server-sealed packet without copying signature images, withheld metadata or certificate claims',async()=>{
  const {context,attestation}=fixture(),envelope=await pack(context)
  expect(verifySeal(envelope)).toBe(true)
  expect(envelope.caseRecord.packetLifecycle).toEqual({attestation})
  expect(envelope.caseRecord.signatureDisclosure).toEqual({integrity:'server_hmac_sha256',executiveSignature:'authenticated_app_attestation_not_certificate_signature',recipientDelivery:'not_asserted'})
  for(const privateValue of ['imageUrl','data:image','sourceManifest','withheld-source-only'])expect(JSON.stringify(envelope)).not.toContain(privateValue)
})
it('includes an own-account acknowledgement bound to the same signature and verified prior download hash',async()=>{
  const {context,attestation,receipt}=fixture(true),envelope=await pack(context)
  expect(envelope.caseRecord.packetLifecycle).toEqual({attestation,receipt})
  expect(envelope.caseRecord.packetLifecycle.receipt.value.archiveSha256).toBe(receipt!.value.archiveSha256)
  expect(envelope.caseRecord.signatureDisclosure.recipientDelivery).toBe('not_asserted')
})
it('preserves exact legacy disclosure and omits new fields without an app attestation',async()=>{
  const {context}=fixture();delete context.lifecycle
  const envelope=await pack(context)
  expect(envelope.caseRecord).not.toHaveProperty('packetLifecycle')
  expect(envelope.caseRecord.signatureDisclosure.executiveSignature).toBe('separate_documentary_record_not_certificate_verified')
})
it('rejects packet, recipient, case, handoff and limited-mode substitution',async()=>{
  for(const changes of [{organizationId:randomUUID()},{grievanceId:randomUUID()},{packetId:randomUUID()},
    {sourcePacketSha256:'d'.repeat(64)},{recipientUserId:'other'},{handoffRecordId:randomUUID()},{contentMode:'limited' as const}]){
    const {context}=fixture();await expect(pack({...context,...changes})).rejects.toThrow(/attestation identity|source fingerprint/)
  }
})
it('rejects altered seals, wrong receipt lineage and changed source content before building an archive',async()=>{
  const {context}=fixture(true);context.lifecycle!.attestation.value.seal='0'.repeat(64)
  await expect(pack(context)).rejects.toThrow(/seal mismatch/)
  const second=fixture(true);second.context.lifecycle!.receipt!.recordId='not-a-uuid'
  await expect(pack(second.context)).rejects.toThrow(/receipt identity/)
  const third=fixture(true),different=fixture(true);third.context.lifecycle!.receipt=different.context.lifecycle!.receipt
  await expect(pack(third.context)).rejects.toThrow(/receipt identity/)
  const changed=fixture();changed.context.content.caseRecord={id:packetScope.caseId,unapproved:'changed'}
  await expect(pack(changed.context)).rejects.toThrow(/source fingerprint/)
})
