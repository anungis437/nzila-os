/** Separate purpose seals retain signed-source lineage; they never retarget the original attestation. */
import { createHash,createHmac,timingSafeEqual } from 'node:crypto'
import { canonicalPythonJson } from '@/lib/audit/canonical-audit-chain'
import { packetLifecycleKey } from './packet-lifecycle-seal'
import { ExternalPacketBindingSchema,ExternalPacketGrantSchema,ExternalPacketReleaseSchema,ExternalPacketReceiptSchema,
  type ExternalPacketBinding,type ExternalPacketGrant,type ExternalPacketRelease,type ExternalPacketReceipt } from './external-packet-contract'
type Unsigned<T>=Omit<T,'seal'>
const hash=(v:unknown)=>createHash('sha256').update(canonicalPythonJson(v)).digest('hex')
export function externalPacketBindingHash(value:unknown){
  const parsed=ExternalPacketBindingSchema.parse(value)
  if(parsed.consentWordingSha256!==createHash('sha256').update(parsed.consentWording,'utf8').digest('hex'))
    throw new Error('External packet exact consent wording hash mismatch')
  return hash(parsed)
}
function mac(value:{purpose:string},key:string){return createHmac('sha256',key).update(value.purpose+'\n'+canonicalPythonJson(value)).digest('hex')}
function verify<T extends {purpose:string;seal:string}>(value:T,key:string){
  const {seal,...body}=value
  if(!timingSafeEqual(Buffer.from(seal,'hex'),Buffer.from(mac(body,key),'hex')))throw new Error('External packet purpose seal mismatch')
  return value
}
function bound(value:{requestId:string;organizationId:string;caseId:string;packetId:string;packetSha256:string;bindingSha256:string;
  representativeUserId:string;representativeOrganizationId:string;attestationRecordId:string;attestationSeal:string},source:ExternalPacketBinding){
  if(value.bindingSha256!==externalPacketBindingHash(source)||value.requestId!==source.requestId||value.organizationId!==source.organizationId
    ||value.caseId!==source.caseId||value.packetId!==source.packetId||value.packetSha256!==source.packetSha256
    ||value.representativeUserId!==source.representativeUserId||value.representativeOrganizationId!==source.representativeOrganizationId
    ||value.attestationRecordId!==source.attestationRecordId||value.attestationSeal!==source.attestationSeal)
    throw new Error('External packet exact source/recipient binding mismatch')
}
function grantBinding(value:ExternalPacketGrant,source:ExternalPacketBinding){
  bound(value,source)
  if(value.issuedBy!==source.issuerUserId||value.approvalRequestId!==source.approvalRequestId||value.expiresAt!==source.expiresAt
    ||Date.parse(value.issuedAt)<Date.parse(source.createdAt)||Date.parse(value.issuedAt)>=Date.parse(value.expiresAt))
    throw new Error('External packet issuer/approval/term mismatch')
}
export function sealExternalPacketGrant(value:Unsigned<ExternalPacketGrant>,binding:ExternalPacketBinding,key=packetLifecycleKey()){
  const parsed=ExternalPacketGrantSchema.parse({...value,seal:mac(value,key)});grantBinding(parsed,binding);return parsed
}
export function verifiedExternalPacketGrant(value:unknown,binding:ExternalPacketBinding,key=packetLifecycleKey()){
  const parsed=verify(ExternalPacketGrantSchema.parse(value),key);grantBinding(parsed,binding);return parsed
}
function releaseBinding(value:ExternalPacketRelease,binding:ExternalPacketBinding,grantRecordId:string,grant:ExternalPacketGrant){
  bound(value,binding)
  if(value.grantRecordId!==grantRecordId||value.grantSeal!==grant.seal||value.releasedBy!==binding.representativeUserId
    ||Date.parse(value.releasedAt)<Date.parse(grant.issuedAt)||Date.parse(value.releasedAt)>=Date.parse(grant.expiresAt))
    throw new Error('External packet named release/term mismatch')
}
export function sealExternalPacketRelease(value:Unsigned<ExternalPacketRelease>,binding:ExternalPacketBinding,grantRecordId:string,grantValue:unknown,key=packetLifecycleKey()){
  const grant=verifiedExternalPacketGrant(grantValue,binding,key),parsed=ExternalPacketReleaseSchema.parse({...value,seal:mac(value,key)})
  releaseBinding(parsed,binding,grantRecordId,grant);return parsed
}
export function verifiedExternalPacketRelease(value:unknown,binding:ExternalPacketBinding,grantRecordId:string,grantValue:unknown,key=packetLifecycleKey()){
  const grant=verifiedExternalPacketGrant(grantValue,binding,key),parsed=verify(ExternalPacketReleaseSchema.parse(value),key)
  releaseBinding(parsed,binding,grantRecordId,grant);return parsed
}
function receiptBinding(value:ExternalPacketReceipt,binding:ExternalPacketBinding,grantRecordId:string,grant:ExternalPacketGrant,release:ExternalPacketRelease){
  bound(value,binding)
  if(value.grantRecordId!==grantRecordId||value.grantSeal!==grant.seal||value.releaseId!==release.releaseId||value.releaseSeal!==release.seal
    ||value.archiveSha256!==release.archiveSha256||value.acknowledgedBy!==binding.representativeUserId
    ||Date.parse(value.acknowledgedAt)<Date.parse(release.releasedAt)||Date.parse(value.acknowledgedAt)>=Date.parse(grant.expiresAt))
    throw new Error('External packet exact named receipt/release/term mismatch')
}
export function sealExternalPacketReceipt(value:Unsigned<ExternalPacketReceipt>,binding:ExternalPacketBinding,grantRecordId:string,grantValue:unknown,releaseValue:unknown,key=packetLifecycleKey()){
  const grant=verifiedExternalPacketGrant(grantValue,binding,key),release=verifiedExternalPacketRelease(releaseValue,binding,grantRecordId,grant,key)
  const parsed=ExternalPacketReceiptSchema.parse({...value,seal:mac(value,key)});receiptBinding(parsed,binding,grantRecordId,grant,release);return parsed
}
export function verifiedExternalPacketReceipt(value:unknown,binding:ExternalPacketBinding,grantRecordId:string,grantValue:unknown,releaseValue:unknown,key=packetLifecycleKey()){
  const grant=verifiedExternalPacketGrant(grantValue,binding,key),release=verifiedExternalPacketRelease(releaseValue,binding,grantRecordId,grant,key)
  const parsed=verify(ExternalPacketReceiptSchema.parse(value),key);receiptBinding(parsed,binding,grantRecordId,grant,release);return parsed
}
