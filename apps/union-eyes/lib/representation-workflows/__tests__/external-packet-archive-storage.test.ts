/** Real archive bytes with a controlled immutable storage/transport port.
 * Not Azure acceptance, current authority, malware scan or delivery proof. */
import {expect,it} from 'vitest'
import type {IntakeStorage} from '@/lib/documents/intake-lifecycle'
import {recoverOrBuildExternalPacketArchive} from '../external-packet-archive-storage'
import {externalArchiveFixture,externalArchiveFixtureKey as key} from './external-packet-fixtures'
function storage(){
 const objects=new Map<string,Buffer>(),writes:string[]=[]
 let loseIntentAck=false,corruptArchiveRead=false,failReads=false
 const port:Pick<IntakeStorage,'put'|'read'>={
  async put(path,bytes){
   if(objects.has(path))throw Object.assign(Error('Immutable object exists'),{statusCode:412,code:'ConditionNotMet'})
   objects.set(path,Buffer.from(bytes));writes.push(path)
   if(loseIntentAck&&path.endsWith('/intent.json')){loseIntentAck=false;throw Error('Controlled lost provider acknowledgement')}
  },
  async read(path,max){
   if(failReads)throw Object.assign(Error('Controlled outage'),{statusCode:503,code:'ServiceUnavailable'})
   const value=objects.get(path)
   if(!value)throw Object.assign(Error('Controlled exact-key absence'),{statusCode:404,code:'BlobNotFound'})
   if(value.length>max)throw Error('Bound exceeded')
   return corruptArchiveRead&&path.endsWith('/archive.zip')?Buffer.concat([value,Buffer.from('changed')]):Buffer.from(value)
  },
 }
 return{objects,writes,port,loseNextIntentAck:()=>{loseIntentAck=true},corruptReads:()=>{corruptArchiveRead=true},outage:()=>{failReads=true}}
}
it('writes/readbacks one exact intent and ZIP then recovers the SAME bytes without overwriting either object',async()=>{
 const f=storage(),input=externalArchiveFixture(),first=await recoverOrBuildExternalPacketArchive(input,f.port,key)
 expect(first.recovered).toBe(false);expect(f.writes).toHaveLength(2)
 const retry=await recoverOrBuildExternalPacketArchive({...input,preparedAt:'2026-11-30T06:11:00.000Z'},f.port,key)
 expect(retry.recovered).toBe(true);expect(retry.intent).toEqual(first.intent);expect(retry.bytes).toEqual(first.bytes)
 expect(f.writes).toHaveLength(2)
})
it('recovers provider-accepted metadata after lost acknowledgement and missing ZIP using its original preparation time',async()=>{
 const f=storage(),input=externalArchiveFixture();f.loseNextIntentAck()
 await expect(recoverOrBuildExternalPacketArchive(input,f.port,key)).rejects.toThrow(/lost provider acknowledgement/)
 expect(f.writes).toHaveLength(1)
 const result=await recoverOrBuildExternalPacketArchive({...input,preparedAt:'2026-11-30T06:12:00.000Z'},f.port,key)
 expect(result.intent.preparedAt).toBe(input.preparedAt);expect(result.recovered).toBe(true);expect(f.writes).toHaveLength(2)
})
it('fails closed on outage or changed actual archive bytes without replacing source artifacts',async()=>{
 const f=storage(),input=externalArchiveFixture();await recoverOrBuildExternalPacketArchive(input,f.port,key)
 const original=[...f.objects].map(([path,bytes])=>[path,Buffer.from(bytes)] as const)
 f.corruptReads();await expect(recoverOrBuildExternalPacketArchive(input,f.port,key)).rejects.toThrow(/readback differs/)
 expect(f.writes).toHaveLength(2);for(const [path,bytes] of original)expect(f.objects.get(path)).toEqual(bytes)
 const unavailable=storage();unavailable.outage()
 await expect(recoverOrBuildExternalPacketArchive(input,unavailable.port,key)).rejects.toMatchObject({statusCode:503})
 expect(unavailable.writes).toHaveLength(0)
})
it('preserves an orphan ZIP rather than silently minting a new intent for previously stored bytes',async()=>{
 const f=storage(),input=externalArchiveFixture();const original=await recoverOrBuildExternalPacketArchive(input,f.port,key)
 const metadata=f.writes.find(path=>path.endsWith('/intent.json'))!,archive=f.writes.find(path=>path.endsWith('/archive.zip'))!
 // Owned in-memory fixture corruption only; production code has no delete path.
 f.objects.delete(metadata)
 await expect(recoverOrBuildExternalPacketArchive(input,f.port,key)).rejects.toThrow(/preserve it for review/)
 expect(f.writes).toHaveLength(2);expect(f.objects.get(archive)).toEqual(original.bytes)
})
