/** Receipt controls only; these values are not real HTTP, provider or database execution evidence. */
import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {baseAntivirusControl,BASE_LOCAL_WORKFLOW_CHECKS,BASE_PROVIDER_JOURNEYS_NOT_EXECUTED,baseLocalWorkflowsPassed,type BaseLocalWorkflowResult} from '../../scripts/bootstrap-v2/base-workflows-served-acceptance'
const receipt=():BaseLocalWorkflowResult=>({status:'PASS_LOCAL_SCOPE',checks:BASE_LOCAL_WORKFLOW_CHECKS.map(id=>({id,status:'PASS'})),providerJourneysNotExecuted:[...BASE_PROVIDER_JOURNEYS_NOT_EXECUTED],fullBaseReleaseQualified:false,cleanup:{originalStatePreserved:true,ownSessionsClosed:true,ownTriageRevoked:true,ownProfilesInactive:true,retainedSyntheticActors:0,errors:[]},limitations:[]})
it('accepts only the exact fourteen local executed checks with mandatory provider non-claims',()=>{expect(baseLocalWorkflowsPassed(receipt())).toBe(true)})
it('refuses omitted/duplicate/unexecuted checks, incomplete cleanup or invented extra actor',()=>{
 for(const alter of [(r:BaseLocalWorkflowResult)=>r.checks.pop(),(r:BaseLocalWorkflowResult)=>r.checks[1]=r.checks[0],(r:BaseLocalWorkflowResult)=>r.checks[0].status='UNEXECUTED',(r:BaseLocalWorkflowResult)=>r.cleanup.originalStatePreserved=false,(r:BaseLocalWorkflowResult)=>r.cleanup.ownSessionsClosed=false,(r:BaseLocalWorkflowResult)=>r.cleanup.ownTriageRevoked=false,(r:BaseLocalWorkflowResult)=>r.cleanup.ownProfilesInactive=false,(r:BaseLocalWorkflowResult)=>r.cleanup.retainedSyntheticActors=1]){const r=receipt();alter(r);expect(baseLocalWorkflowsPassed(r)).toBe(false)}
})
it('cannot promote an offline scope receipt into complete base or provider qualification',()=>{
 const missing=receipt();missing.providerJourneysNotExecuted.pop();expect(baseLocalWorkflowsPassed(missing)).toBe(false)
 const invented={...receipt(),fullBaseReleaseQualified:true} as unknown as BaseLocalWorkflowResult;expect(baseLocalWorkflowsPassed(invented)).toBe(false)
})

it('uses the canonical68-byte scanner control rather than an escaping-dependent lookalike',()=>{
 const bytes=baseAntivirusControl();expect(bytes).toHaveLength(68);expect([...bytes].filter(b=>b===92)).toHaveLength(1)
 expect(createHash('sha256').update(bytes).digest('hex')).toBe('275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f')
})
