/** Authorized byte release of the exact signed external-purpose envelope.
 * Existing immutable object storage and ClamAV are reused; a generated ZIP is
 * not a fabricated document/version, provider delivery or recipient receipt. */
import {createHash} from 'node:crypto'
import {ApiError} from '@/lib/api/errors'
import {drizzleExecutor} from '@/lib/authority/store/route-adapter'
import {withRLSContext,type RLSTx} from '@/lib/db/with-rls-context'
import {blobIntakeStorage} from '@/lib/documents/intake-storage'
import {scanBufferWithClamAV} from '@/lib/security/clamav'
import {HANDOFF_MAX_FILE_BYTES,HANDOFF_MAX_TOTAL_BYTES} from './handoff-archive-format'
import type {RepresentationActor} from './service'
import {ExternalPacketDownloadCommandSchema,type ExternalPacketRelease} from './external-packet-contract'
import {verifiedExternalPacketGrant,verifiedExternalPacketRelease,sealExternalPacketRelease} from './external-packet-seal'
import {verifyExternalPacketSourceRows} from './external-packet-document-source'
import {recoverOrBuildExternalPacketArchive} from './external-packet-archive-storage'
import {readExternalPacketIn,externalPacketNowIn,appendExternalPacketEventIn} from './external-packet-lifecycle-service'
type SourceRows=Parameters<typeof verifyExternalPacketSourceRows>[1]
const unavailable=()=>ApiError.conflict('The exact packet bytes or current release authority could not be verified. Preserve the same operation and reload.')
const hash=(v:Buffer)=>createHash('sha256').update(v).digest('hex')
export async function releaseExternalPacketIn(tx:RLSTx,actor:RepresentationActor,requestId:string,input:unknown){
 const command=ExternalPacketDownloadCommandSchema.parse(input),view=await readExternalPacketIn(tx,actor,requestId)
 if(view.bindingSha256!==command.bindingSha256)throw unavailable()
 if(view.party!=='recipient'||!view.permissions.canDownload||actor.userId!==view.binding.representativeUserId
  ||actor.organizationId!==view.binding.representativeOrganizationId)throw ApiError.forbidden('Current named-recipient packet release authority is required.')
 const grant=view.events.find(e=>e.kind==='grant_issued')
 if(!grant?.payload?.grant)throw unavailable()
 const signedGrant=verifiedExternalPacketGrant(grant.payload.grant,view.binding)
 const prior=view.events.find(e=>e.operationId===command.operationId&&e.recordedBy===actor.userId)
 let priorRelease:ExternalPacketRelease|null=null
 if(prior){
  if(prior.kind!=='archive_released'||!prior.payload?.release)throw unavailable()
  priorRelease=verifiedExternalPacketRelease(prior.payload.release,view.binding,grant.id,signedGrant)
  if(priorRelease.operationId!==command.operationId||priorRelease.releaseId!==prior.id)throw unavailable()
 }
 const raw=(await drizzleExecutor(tx).query<{value:SourceRows|null}>(
  'SELECT public.ue_external_packet_document_source_v1($1::uuid) value',[view.requestId])).rows[0]?.value
 if(!raw)throw unavailable()
 const source=verifyExternalPacketSourceRows(view.binding,raw)
 const files=[];let total=0
 for(const file of source.admitted){
  total+=file.sizeBytes
  if(!Number.isSafeInteger(file.sizeBytes)||file.sizeBytes<1||file.sizeBytes>HANDOFF_MAX_FILE_BYTES||total>HANDOFF_MAX_TOTAL_BYTES)throw unavailable()
  const bytes=await blobIntakeStorage.read(file.storageKey,file.sizeBytes)
  if(bytes.length!==file.sizeBytes||hash(bytes)!==file.contentSha256)throw unavailable()
  const scan=await scanBufferWithClamAV(bytes)
  if(scan.status!=='clean'||scan.engine!=='clamav')throw unavailable()
  files.push({documentId:file.documentId,versionId:file.versionId,versionNo:file.versionNo,
   contentSha256:file.contentSha256,mimeType:file.mimeType,bytes})
 }
 const built=await recoverOrBuildExternalPacketArchive({binding:view.binding,grantRecordId:grant.id,grant:signedGrant,
  attestation:source.signed,source:source.source,files,operationId:command.operationId,preparedAt:await externalPacketNowIn(tx)})
 // Source, canonical standing, classification, consent, office and expiry are
 // checked again after storage/scanning/ZIP/readback. No bytes return on a
 // failed final check; create-only artifacts are retained for exact recovery.
 const current=await readExternalPacketIn(tx,actor,view.requestId)
 if(!current.permissions.canDownload||current.bindingSha256!==view.bindingSha256)throw unavailable()
 if(priorRelease){
  if(priorRelease.archiveSha256!==built.intent.archiveSha256||priorRelease.sizeBytes!==built.bytes.length)throw unavailable()
  return{bytes:built.bytes,release:priorRelease,replay:true as const}
 }
 const at=await externalPacketNowIn(tx),release=sealExternalPacketRelease({purpose:'ue-external-packet-release/1',requestId:view.requestId,
  organizationId:view.binding.organizationId,caseId:view.caseId,packetId:view.binding.packetId,packetSha256:view.binding.packetSha256,
  bindingSha256:view.bindingSha256,representativeUserId:actor.userId,representativeOrganizationId:actor.organizationId,
  attestationRecordId:view.binding.attestationRecordId,attestationSeal:view.binding.attestationSeal,
  operationId:command.operationId,releaseId:command.operationId,grantRecordId:grant.id,grantSeal:signedGrant.seal,
  releasedBy:actor.userId,releasedAt:at,archiveSha256:built.intent.archiveSha256,sizeBytes:built.bytes.length},view.binding,grant.id,signedGrant)
 await appendExternalPacketEventIn(tx,actor,view,{kind:'archive_released',eventId:release.releaseId,operationId:command.operationId,at,
  payload:{bindingSha256:view.bindingSha256,release}})
 return{bytes:built.bytes,release,replay:false as const}
}
export const releaseExternalPacket=(actor:RepresentationActor,id:string,input:unknown)=>withRLSContext({organizationId:actor.organizationId},
 tx=>releaseExternalPacketIn(tx,actor,id,input))
