import {randomUUID} from 'node:crypto'
import {describe,it,expect} from 'vitest'
import {ExternalRecipientCodeSourceSchema,ExternalRecipientCodeRevocationSchema,externalRecipientSharingCode,
 parseExternalRecipientSharingCode,verifyExternalRecipientSharingCode,externalRecipientCodeTerminalId} from '../external-recipient-code'
const key='recipient-sharing-controlled-test-key-only-0001'
const fixture=()=>{
 const input={organizationId:randomUUID(),recipientUserId:'native:canonical-text:recipient',codeId:randomUUID()}
 const value=externalRecipientSharingCode(input,key),createdAt='2026-11-30T10:00:00.000Z',expiresAt='2026-11-30T10:15:00.000Z'
 return{input,...value,source:{version:1,phase:'created',...input,tokenSha256:value.tokenSha256,createdAt,expiresAt}}
}
describe('recipient-owned sharing-code integrity (no case or release authority)',()=>{
 it('reproduces one lost-ack code without storing its secret or disclosing recipient identity inside the token',()=>{
  const f=fixture(),again=externalRecipientSharingCode(f.input,key)
  expect(again).toEqual({token:f.token,tokenSha256:f.tokenSha256})
  expect(externalRecipientSharingCode({...f.input,organizationId:f.input.organizationId.toUpperCase(),codeId:f.input.codeId.toUpperCase()},key)).toEqual(again)
  expect(externalRecipientCodeTerminalId(f.input.codeId.toUpperCase())).toBe(externalRecipientCodeTerminalId(f.input.codeId))
  expect(parseExternalRecipientSharingCode(f.token)).toEqual({codeId:f.input.codeId,tokenSha256:f.tokenSha256})
  expect(f.token).not.toContain(f.input.recipientUserId);expect(f.token).not.toContain(f.input.organizationId)
  expect(JSON.stringify(f.source)).not.toContain(f.token)
  expect(verifyExternalRecipientSharingCode(f.token,f.source,new Date('2026-11-30T10:14:59.999Z'),key)).toEqual(f.source)
 })
 it('rejects swapped principal/org/id/hash, forged secrets, wrong key, future, exact expiry and malformed terms',()=>{
  const f=fixture(),at=new Date('2026-11-30T10:01:00Z')
  for(const change of[{recipientUserId:'other:canonical'},{organizationId:randomUUID()},{codeId:randomUUID()},{tokenSha256:'0'.repeat(64)}])
   expect(()=>verifyExternalRecipientSharingCode(f.token,{...f.source,...change},at,key)).toThrow()
  expect(()=>verifyExternalRecipientSharingCode(f.token.replace(/.$/,f.token.endsWith('A')?'B':'A'),f.source,at,key)).toThrow()
  expect(()=>verifyExternalRecipientSharingCode(f.token,f.source,at,key+'rotated')).toThrow()
  for(const time of['2026-11-30T09:59:59.999Z','2026-11-30T10:15:00.000Z','bad'])
   expect(()=>verifyExternalRecipientSharingCode(f.token,f.source,new Date(time),key)).toThrow()
  expect(()=>ExternalRecipientCodeSourceSchema.parse({...f.source,expiresAt:'2026-12-01T10:00:00Z'})).toThrow()
  expect(()=>parseExternalRecipientSharingCode('uep1.'+f.input.codeId+'.https://example.invalid')).toThrow()
 })
 it('uses the same global terminal identity for revoke/consume and forbids partial or same-org outcome tuples',()=>{
  const f=fixture(),id=externalRecipientCodeTerminalId(f.input.codeId)
  expect(id).toMatch(/^[a-f0-9-]{14}8[a-f0-9-]+$/);expect(externalRecipientCodeTerminalId(f.input.codeId)).toBe(id)
  expect(externalRecipientCodeTerminalId(randomUUID())).not.toBe(id)
  const value={version:1,phase:'revoked',codeId:f.input.codeId,codeOrganizationId:f.input.organizationId,
   recipientUserId:f.input.recipientUserId,tokenSha256:f.tokenSha256,recordedAt:f.source.createdAt,
   sourceOrganizationId:null,caseId:null,representationAuthorityId:null}
  expect(ExternalRecipientCodeRevocationSchema.parse(value)).toEqual(value)
  expect(()=>ExternalRecipientCodeRevocationSchema.parse({...value,phase:'consumed'})).toThrow()
  expect(()=>ExternalRecipientCodeRevocationSchema.parse({...value,phase:'consumed',sourceOrganizationId:f.input.organizationId,
   caseId:randomUUID(),representationAuthorityId:randomUUID()})).toThrow()
  const consumed={...value,phase:'consumed',sourceOrganizationId:randomUUID(),caseId:randomUUID(),representationAuthorityId:randomUUID()}
  expect(()=>ExternalRecipientCodeRevocationSchema.parse(consumed)).toThrow()
 })
})
