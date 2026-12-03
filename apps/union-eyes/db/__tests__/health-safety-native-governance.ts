/** Real synthetic rule adoption, mandate approval/acceptance and designated assignment.
 * This helper grants no authority as owner and substitutes no kernel or database verdict. */
import {randomUUID} from 'node:crypto'
import {adoptGuardedIssuanceRule,type GuardedWithin,type FixtureParty} from '../../scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import {DEFAULT_ISSUANCE_TEMPLATES} from '@/lib/authority/issuance'
import {activeMembershipSource} from '@/lib/authority/store/active-membership-source'
import {requestIssuanceApproval,issueMandate,acceptInstrument,assignCase} from '@/lib/authority/store/lifecycle'
import {recordApprovalDecision} from '@/lib/authority/store/mutations'

export async function prepareHealthSafetyNativeGovernance(within:GuardedWithin,party:FixtureParty){
 const deps={memberships:activeMembershipSource}
 const adopted=[]
 for(const [domain,operation] of [['supervisory','issue'],['case_assignment','issue']] as const){
  const template=DEFAULT_ISSUANCE_TEMPLATES.find(entry=>entry.domain===domain&&entry.operation===operation)
  if(!template)throw Error(`Exact existing ${domain}/${operation} template is required`)
  const {rationale:_rationale,...source}=template
  adopted.push(await adoptGuardedIssuanceRule(within,party,source))
 }
 return {
  adopted,
  async assign(caseId:string,assigneeUserId=party.handler.userId){
   const issuer=party.executives[0],approver=party.executives[1],holder=party.officer,id=randomUUID()
   const mandate={id,instrumentId:id,organizationId:party.organizationId,issuerUserId:issuer.userId,holderUserId:holder.userId,
    kind:'supervisory' as const,powers:['read','assign'],scope:{resourceIds:[caseId]},sourceInstrument:`Disposable H&S native case designation ${id}`,
    effectiveAt:new Date(Date.now()-60_000),expiresAt:new Date(Date.now()+3_600_000)}
   const approvalRequestId=await within(issuer,(_tx,exec)=>requestIssuanceApproval(exec,deps,{...mandate,namedApproverIds:[approver.userId]}))
   await within(approver,(_tx,exec)=>recordApprovalDecision(exec,deps,{organizationId:party.organizationId,approvalRequestId,approverUserId:approver.userId,decision:'approved'}))
   await within(issuer,(_tx,exec)=>issueMandate(exec,deps,{...mandate,approvalRequestId}))
   await within(holder,(_tx,exec)=>acceptInstrument(exec,{organizationId:party.organizationId,instrumentType:'mandate',instrumentId:id,holderUserId:holder.userId}))
   const relationship=await within(holder,(_tx,exec)=>assignCase(exec,deps,{organizationId:party.organizationId,issuerUserId:holder.userId,caseId,assigneeUserId,effectiveAt:new Date(Date.now()-30_000)}))
   return {mandateId:id,approvalRequestId,relationship}
  },
 }
}
