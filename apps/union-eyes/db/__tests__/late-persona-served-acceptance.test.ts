import {describe,it,expect} from 'vitest'
import {ACCEPTED_PLATFORM_STAFF_CHECKS,acceptedPlatformStaffPassed,assertAcceptedStaffDiagnostic,type AcceptedPlatformStaffResult} from '../../scripts/bootstrap-v2/accepted-platform-staff-served-acceptance'
import {DUAL_CUSTOMER_CHECKS,dualCustomerPassed,type DualCustomerResult} from '../../scripts/bootstrap-v2/dual-customer-served-acceptance'

const staff=():AcceptedPlatformStaffResult=>({status:'PASS',checks:ACCEPTED_PLATFORM_STAFF_CHECKS.map(id=>({id,status:'PASS'})),cleanup:{ownerRoleRestored:true,consentTerminal:true,mandateRevoked:true,rulesRetired:true,originalStatePreserved:true,ownSessionsClosed:true,newOfficeMembershipsInactive:true,retainedSyntheticActors:2,errors:[]},limitations:[]})
const dual=():DualCustomerResult=>({status:'PASS',checks:DUAL_CUSTOMER_CHECKS.map(id=>({id,status:'PASS'})),cleanup:{ownerRoleRestored:true,originalStatePreserved:true,ownSessionsClosed:true,newOfficeMembershipsInactive:true,retainedSyntheticActors:1,errors:[]},limitations:[]})
const diagnostic=()=>({organizationId:'synthetic-target',grantId:'synthetic-grant',purpose:'operational_diagnostics',expiresAt:'2026-11-30T14:00Z',observedAt:'2026-11-30T13:30Z',ingestionBatchStates:{failed:2},serviceHealth:'not_assessed'})

describe('late persona probe metadata controls only, no store or application execution',()=>{
 it('requires the exact ten accepted-staff checks and every actual phase',()=>{
  expect(ACCEPTED_PLATFORM_STAFF_CHECKS).toHaveLength(10);expect(acceptedPlatformStaffPassed(staff())).toBe(true)
  for(const id of ACCEPTED_PLATFORM_STAFF_CHECKS)for(const status of ['FAIL','UNEXECUTED'] as const){const row=staff();row.checks.find(check=>check.id===id)!.status=status;expect(acceptedPlatformStaffPassed(row)).toBe(false)}
  const missing=staff();missing.checks.pop();expect(acceptedPlatformStaffPassed(missing)).toBe(false)
  const duplicate=staff();duplicate.checks[9]={...duplicate.checks[0]};expect(acceptedPlatformStaffPassed(duplicate)).toBe(false)
 })
 it('refuses staff receipts without real consent/mandate/rule closure or exact synthetic actor count',()=>{
  for(const key of ['ownerRoleRestored','consentTerminal','mandateRevoked','rulesRetired','originalStatePreserved','ownSessionsClosed','newOfficeMembershipsInactive'] as const){const row=staff();row.cleanup[key]=false;expect(acceptedPlatformStaffPassed(row)).toBe(false)}
  for(const count of [0,1,3]){const row=staff();row.cleanup.retainedSyntheticActors=count;expect(acceptedPlatformStaffPassed(row)).toBe(false)}
  const errors=staff();errors.cleanup.errors=['CLOSURE_FAILED'];expect(acceptedPlatformStaffPassed(errors)).toBe(false)
 })
 it('requires the exact five dual-customer checks and complete original-state/session preservation',()=>{
  expect(DUAL_CUSTOMER_CHECKS).toHaveLength(5);expect(dualCustomerPassed(dual())).toBe(true)
  for(const id of DUAL_CUSTOMER_CHECKS){const row=dual();row.checks.find(check=>check.id===id)!.status='UNEXECUTED';expect(dualCustomerPassed(row)).toBe(false)}
  const duplicate=dual();duplicate.checks[4]={...duplicate.checks[0]};expect(dualCustomerPassed(duplicate)).toBe(false)
  for(const key of ['ownerRoleRestored','originalStatePreserved','ownSessionsClosed','newOfficeMembershipsInactive'] as const){const row=dual();row.cleanup[key]=false;expect(dualCustomerPassed(row)).toBe(false)}
  const extra=dual();extra.cleanup.retainedSyntheticActors=2;expect(dualCustomerPassed(extra)).toBe(false)
 })
 it('accepts only actual aggregate states while preserving not-assessed uncertainty',()=>{
  expect(()=>assertAcceptedStaffDiagnostic(diagnostic(),'synthetic-target','synthetic-grant',{failed:2})).not.toThrow()
  expect(()=>assertAcceptedStaffDiagnostic({...diagnostic(),serviceHealth:'healthy'},'synthetic-target','synthetic-grant',{failed:2})).toThrow()
  expect(()=>assertAcceptedStaffDiagnostic(diagnostic(),'another-target','synthetic-grant',{failed:2})).toThrow()
  expect(()=>assertAcceptedStaffDiagnostic(diagnostic(),'synthetic-target','synthetic-grant',{failed:1})).toThrow('DIAGNOSTIC_MUST_MATCH_REAL_TARGET_STATE_COUNTS')
 })
 it('rejects any case, medical, member or source-error content in a diagnostic receipt',()=>{
  for(const field of ['cases','medical','members','errorSummary','metadata','sourceSystem'])expect(()=>assertAcceptedStaffDiagnostic({...diagnostic(),[field]:'not permitted'},'synthetic-target','synthetic-grant',{failed:2})).toThrow('DIAGNOSTIC_MUST_EXPOSE_ONLY_DECLARED_AGGREGATES')
 })
})
