import {describe,expect,it} from 'vitest'
import {repositoryVersionReadback} from './repository-version-readback'
const documentId='11111111-1111-4111-8111-111111111111',versionId='22222222-2222-4222-8222-222222222222',other='33333333-3333-4333-8333-333333333333'
const body={success:true,data:{id:documentId,versions:[{id:versionId}]}}
describe('accepted version independent readback',()=>{
 it('confirms only a successful detail read containing the accepted document/version tuple',()=>{
  expect(repositoryVersionReadback(body,documentId,versionId)).toBe(true)
  expect(repositoryVersionReadback(body,other,versionId)).toBe(false)
  expect(repositoryVersionReadback(body,documentId,other)).toBe(false)
 })
 it.each([null,{}, {success:false,data:body.data},{success:true,data:{id:documentId,versions:[]}}, {success:true,data:{id:documentId,versions:[{id:42}]}}])('keeps malformed or absent version evidence unconfirmed: %j',value=>{
  expect(repositoryVersionReadback(value,documentId,versionId)).toBe(false)
 })
 it('refuses malformed JSON text and a missing body without making a creation confirmation',()=>{
  expect(repositoryVersionReadback('{broken',documentId,versionId)).toBe(false)
  expect(repositoryVersionReadback(undefined,documentId,versionId)).toBe(false)
 })
})
