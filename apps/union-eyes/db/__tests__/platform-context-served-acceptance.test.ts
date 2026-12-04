import {describe,it,expect} from 'vitest'
import {PLATFORM_CONTEXT_CHECKS,platformContextServedPassed,assertPlatformContextDirectory,type PlatformContextServedResult} from '../../scripts/bootstrap-v2/platform-context-served-acceptance'

const receipt=():PlatformContextServedResult=>({status:'PASS',checks:PLATFORM_CONTEXT_CHECKS.map(id=>({id,status:'PASS'})),
 cleanup:{ownerRoleRestored:true,originalBusinessPreserved:true,originalIdentityAuthorityPreserved:true,ownSessionsClosed:true,newGraphRowsRetained:3,errors:[]},limitations:[]})
const directory=()=>({id:'own-node',name:'Synthetic node',slug:'synthetic-node',organization_type:'region',parent_id:'own-parent',hierarchy_level:2,hierarchy_path:['own-parent'],status:'active'})

describe('platform context source-probe receipt and directory controls, no application execution',()=>{
 it('requires the exact eight declared source checks',()=>{
  expect(PLATFORM_CONTEXT_CHECKS).toHaveLength(8)
  expect(new Set(PLATFORM_CONTEXT_CHECKS).size).toBe(8)
  expect(platformContextServedPassed(receipt())).toBe(true)
  const missing=receipt();missing.checks.pop();expect(platformContextServedPassed(missing)).toBe(false)
  const duplicate=receipt();duplicate.checks[7]={...duplicate.checks[0]};expect(platformContextServedPassed(duplicate)).toBe(false)
  const extra=receipt();extra.checks.push({...extra.checks[0]});expect(platformContextServedPassed(extra)).toBe(false)
 })
 it('rejects every failed or unexecuted context check',()=>{
  for(const id of PLATFORM_CONTEXT_CHECKS)for(const status of ['UNEXECUTED','FAIL'] as const){
   const changed=receipt();changed.checks.find(row=>row.id===id)!.status=status
   expect(platformContextServedPassed(changed)).toBe(false)
  }
  const failed=receipt();failed.status='FAIL';expect(platformContextServedPassed(failed)).toBe(false)
 })
 it('refuses incomplete restoration, altered original authority and open own sessions',()=>{
  for(const key of ['ownerRoleRestored','originalBusinessPreserved','originalIdentityAuthorityPreserved','ownSessionsClosed'] as const){
   const changed=receipt();changed.cleanup[key]=false;expect(platformContextServedPassed(changed)).toBe(false)
  }
  const errors=receipt();errors.cleanup.errors=['OWNED_SESSION_OR_PRESERVATION_PROOF_FAILED'];expect(platformContextServedPassed(errors)).toBe(false)
  for(const count of [0,2,4]){const changed=receipt();changed.cleanup.newGraphRowsRetained=count;expect(platformContextServedPassed(changed)).toBe(false)}
 })
 it('admits only the actual affiliated directory projection and declared metadata',()=>{
  expect(assertPlatformContextDirectory(directory(),'own-node')).toEqual(directory())
  expect(assertPlatformContextDirectory({...directory(),childCount:1},'own-node',['childCount'])).toMatchObject({childCount:1})
  expect(()=>assertPlatformContextDirectory(directory(),'other-node')).toThrow('EXACT_AFFILIATED_ORGANIZATION_REQUIRED')
  const missing=directory() as Record<string,unknown>;delete missing.hierarchy_path
  expect(()=>assertPlatformContextDirectory(missing,'own-node')).toThrow('DIRECTORY_FIELD_MISSING')
 })
 it('rejects private roster, count, contact, case and provenance fields on affiliations',()=>{
  for(const field of ['member_count','active_member_count','email','phone','settings','activeClaims','billing_contact_id','created_by','legacy_org_id','clinicalNotes']){
   expect(()=>assertPlatformContextDirectory({...directory(),[field]:'must not escape'},'own-node')).toThrow('AFFILIATION_EXPOSED_PRIVATE_FIELD')
  }
 })
})
