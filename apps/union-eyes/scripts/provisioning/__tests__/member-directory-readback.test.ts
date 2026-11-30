import {randomUUID} from 'node:crypto'
import {expect,it} from 'vitest'
import {reconcileProvisionedMemberRows} from '../provision-synthetic-institution'
import {SYNTHETIC_PROVISIONING_SOURCE} from '../synthetic-dataset'

const fixture=()=>{
 const planned=[{id:randomUUID(),userId:'synthetic:member:one',membershipNumber:'000123'}],tag='controlled-readback'
 const actual=[{id:randomUUID(),user_id:planned[0].userId,membership_number:'000123',owned_origin:true,
  metadata:{synthetic:true,provisioningSource:SYNTHETIC_PROVISIONING_SOURCE,datasetTag:tag,syntheticMemberId:planned[0].id}}]
 return{planned,actual,tag}
}
it('binds actual returned directory IDs while separating deterministic semantic identity from physical row identity',()=>{
 const f=fixture(),a=reconcileProvisionedMemberRows(f.planned,f.actual,f.tag)
 expect(a.rows).toEqual([{sourceMemberId:f.planned[0].id,directoryId:f.actual[0].id,userId:f.planned[0].userId}])
 const b=reconcileProvisionedMemberRows(f.planned,[{...f.actual[0],id:randomUUID()}],f.tag)
 expect(b.semanticSha256).toBe(a.semanticSha256);expect(b.physicalSha256).not.toBe(a.physicalSha256)
})
it('refuses missing, duplicate, mismatched, unowned or wrong-dataset rows instead of counting planned IDs as actual data',()=>{
 const f=fixture()
 for(const rows of [[],[...f.actual,...f.actual],[{...f.actual[0],owned_origin:false}],[{...f.actual[0],membership_number:'123'}],
  [{...f.actual[0],metadata:{...f.actual[0].metadata,datasetTag:'another-fixture'}}],
  [{...f.actual[0],metadata:{...f.actual[0].metadata,syntheticMemberId:randomUUID()}}]])
  expect(()=>reconcileProvisionedMemberRows(f.planned,rows,f.tag)).toThrow('rows_not_visible')
})
it('preserves exact historical deterministic-ID fixture provenance without adopting an unrelated existing profile',()=>{
 const f=fixture(),metadata={synthetic:true,provisioningSource:SYNTHETIC_PROVISIONING_SOURCE}
 expect(reconcileProvisionedMemberRows(f.planned,[{...f.actual[0],id:f.planned[0].id,metadata}],f.tag).rows[0].directoryId).toBe(f.planned[0].id)
 expect(()=>reconcileProvisionedMemberRows(f.planned,[{...f.actual[0],metadata}],f.tag)).toThrow('rows_not_visible')
})
