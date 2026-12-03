/** Recoverable generated artifacts in the EXISTING create-only blob adapter.
 * No document/version/intake row is fabricated for an exported ZIP. An intent
 * is not settled delivery; current source authorization and SQL audit remain
 * the caller's same-transaction obligations before returning any bytes.
 */
import {z} from 'zod'
import {canonicalPythonJson} from '@/lib/audit/canonical-audit-chain'
import type {IntakeStorage} from '@/lib/documents/intake-lifecycle'
import {packetLifecycleKey} from './packet-lifecycle-seal'
import {buildExternalPacketArchive,verifiedExternalPacketArchiveIntent,verifyExternalPacketArchiveReadback,
 type ExternalPacketArchiveInput,type ExternalPacketArchiveIntent} from './external-packet-archive-format'
import {HANDOFF_MAX_ARCHIVE_BYTES} from './handoff-archive-format'
type ArtifactStorage=Pick<IntakeStorage,'put'|'read'>
const MAX_INTENT_BYTES=64*1024
function keys(input:ExternalPacketArchiveInput){
 const org=z.uuid().parse(input.binding.organizationId),request=z.uuid().parse(input.binding.requestId),operation=z.uuid().parse(input.operationId)
 const prefix=`external-packet-artifacts/${org.toLowerCase()}/${request.toLowerCase()}/${operation.toLowerCase()}`
 return{intent:prefix+'/intent.json',archive:prefix+'/archive.zip'}
}
/** Only an actual provider not-found for the exact owned key means absent.
 * Timeouts, permission failures and scanner/storage errors remain visible. */
async function readOptional(storage:ArtifactStorage,key:string,max:number){
 try{return await storage.read(key,max)}catch(error){
  const e=error as {statusCode?:number;code?:string}
  if(e.statusCode===404&&['BlobNotFound','ResourceNotFound'].includes(e.code??''))return null
  throw error
 }
}
function existingIntent(bytes:Buffer,input:ExternalPacketArchiveInput,key:string){
 if(bytes.length<1||bytes.length>MAX_INTENT_BYTES)throw Error('External archive intent exceeds its bound')
 const value=verifiedExternalPacketArchiveIntent(JSON.parse(bytes.toString('utf8')),input.binding,input.grantRecordId,input.grant,input.operationId,key)
 if(!bytes.equals(Buffer.from(canonicalPythonJson(value),'utf8')))throw Error('External archive intent bytes differ from the server canonical record')
 return value
}
export async function recoverOrBuildExternalPacketArchive(input:ExternalPacketArchiveInput,storage?:ArtifactStorage,key=packetLifecycleKey()){
 const port=storage??(await import('@/lib/documents/intake-storage')).blobIntakeStorage,path=keys(input)
 let intent:ExternalPacketArchiveIntent,bytes:Buffer
 const prior=await readOptional(port,path.intent,MAX_INTENT_BYTES)
 if(prior){
  intent=existingIntent(prior,input,key)
  const stored=await readOptional(port,path.archive,HANDOFF_MAX_ARCHIVE_BYTES)
  if(stored){verifyExternalPacketArchiveReadback(stored,intent);return{bytes:stored,intent,recovered:true as const}}
  // Reconstruct using the first frozen preparation time, never a retry's new
  // timestamp. Changed bytes/format/source fail without overwriting artifacts.
  const rebuilt=await buildExternalPacketArchive({...input,preparedAt:intent.preparedAt},key)
  verifyExternalPacketArchiveReadback(rebuilt.bytes,intent)
  if(rebuilt.intent.envelopeSeal!==intent.envelopeSeal)throw Error('External archive source envelope changed during recovery')
  bytes=rebuilt.bytes
 }else{
  if(await readOptional(port,path.archive,HANDOFF_MAX_ARCHIVE_BYTES))throw Error('External archive has no verified intent; preserve it for review')
  const built=await buildExternalPacketArchive(input,key);intent=built.intent;bytes=built.bytes
  const encoded=Buffer.from(canonicalPythonJson(intent),'utf8')
  if(encoded.length>MAX_INTENT_BYTES)throw Error('External archive intent exceeds its bound')
  await port.put(path.intent,encoded,'application/json')
  const persisted=await port.read(path.intent,MAX_INTENT_BYTES)
  const checked=existingIntent(persisted,input,key)
  if(!encoded.equals(persisted)||checked.seal!==intent.seal)throw Error('External archive intent storage readback differs')
 }
 await port.put(path.archive,bytes,'application/zip')
 const readback=await port.read(path.archive,HANDOFF_MAX_ARCHIVE_BYTES)
 verifyExternalPacketArchiveReadback(readback,intent)
 return{bytes:readback,intent,recovered:!!prior}
}
