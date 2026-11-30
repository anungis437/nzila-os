/** Actual deterministic ZIP/readback bytes with controlled source/keys.
 * No current authority, provider storage, release or recipient-delivery claim. */
import {createHash,randomUUID} from 'node:crypto'
import JSZip from 'jszip'
import {expect,it} from 'vitest'
import {ExternalPacketReleaseSchema} from '../external-packet-contract'
import {buildExternalPacketArchive,verifiedExternalPacketArchiveIntent,verifyExternalPacketArchiveReadback} from '../external-packet-archive-format'
import {externalArchiveFixture as fixture,externalArchiveFixtureKey as key} from './external-packet-fixtures'
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex')

it('produces a distinct sealed external archive with exact bytes and preserves original named-recipient signature lineage',async()=>{
 const input=fixture(),before=JSON.stringify(input.source),result=await buildExternalPacketArchive(input,key)
 const zip=await JSZip.loadAsync(result.bytes,{checkCRC32:true}),manifest=JSON.parse(await zip.file('external-manifest.json')!.async('string'))
 expect(manifest).toMatchObject({purpose:'ue-external-packet-archive/1',representativeUserId:input.binding.representativeUserId,
  originalRecipientUserId:'original-internal',packetSha256:input.binding.packetSha256,attestationSeal:input.attestation.seal,
  disclosure:{originalPacket:'preserved_without_retargeting',recipientDelivery:'not_asserted'}})
 const original=JSON.parse(await zip.file('source/executive-attestation.json')!.async('string'))
 expect(original.value).toEqual(input.attestation);expect(original.value.recipientUserId).toBe('original-internal')
 expect(await zip.file(`documents/${input.files[0].documentId}/${input.files[0].versionId}.bin`)!.async('nodebuffer')).toEqual(input.files[0].bytes)
 expect(JSON.stringify(input.source)).toBe(before)
 for(const descriptor of manifest.entries){const bytes=await zip.file(descriptor.name)!.async('nodebuffer');expect(hash(bytes)).toBe(descriptor.sha256);expect(bytes.length).toBe(descriptor.sizeBytes)}
 expect(JSON.stringify(manifest)).not.toContain('private-server-key-not-an-archive-entry')
})
it('reconstructs identical archive bytes from a frozen intent and verifies actual readback without claiming a release',async()=>{
 const input=fixture(),a=await buildExternalPacketArchive(input,key),b=await buildExternalPacketArchive(input,key)
 expect(a.bytes).toEqual(b.bytes);expect(a.intent).toEqual(b.intent)
 const verified=verifiedExternalPacketArchiveIntent(a.intent,input.binding,input.grantRecordId,input.grant,input.operationId,key)
 expect(()=>verifyExternalPacketArchiveReadback(a.bytes,verified)).not.toThrow()
 expect(ExternalPacketReleaseSchema.safeParse(verified).success).toBe(false)
 expect(()=>verifyExternalPacketArchiveReadback(Buffer.concat([a.bytes,Buffer.from('tampered')]),verified)).toThrow(/readback/)
 expect(()=>verifiedExternalPacketArchiveIntent(a.intent,input.binding,input.grantRecordId,input.grant,randomUUID(),key)).toThrow(/differs/)
})
it('refuses changed original manifest authorship or source content even when the claimed source SHA fields are unchanged',async()=>{
 const input=fixture()
 await expect(buildExternalPacketArchive({...input,source:{...input.source,manifest:{...input.source.manifest,assembledBy:'forged'}}},key)).rejects.toThrow(/source identity or digest/)
 await expect(buildExternalPacketArchive({...input,source:{...input.source,content:{...input.source.content,caseRecord:{id:input.binding.caseId,changed:'unapproved'}}}},key)).rejects.toThrow()
})
it('refuses substituted version bytes, counsel-controlled source and a term outside the exact signed grant',async()=>{
 const input=fixture()
 await expect(buildExternalPacketArchive({...input,files:[{...input.files[0],bytes:Buffer.from('different bytes')}]},key)).rejects.toThrow(/exact admitted/)
 await expect(buildExternalPacketArchive({...input,files:[{...input.files[0],versionId:randomUUID()}]},key)).rejects.toThrow(/exact admitted/)
 await expect(buildExternalPacketArchive(fixture('counsel_controlled'),key)).rejects.toThrow(/exact admitted/)
 await expect(buildExternalPacketArchive({...input,preparedAt:input.binding.expiresAt},key)).rejects.toThrow(/grant term/)
})
