/** Fixed selected-runtime expectations, never application authorization. */
import assert from 'node:assert/strict'
import {UE_TEST_USERS} from '../../tests/fixtures/test-users'
import {getFixture,type StakeholderRole} from './role-fixtures'

export function stakeholderNavigationCase(role:StakeholderRole,canonical:boolean){
 const fixture=getFixture(role)
 const refusal=canonical&&[UE_TEST_USERS.platformOperator.userId,UE_TEST_USERS.auditorReadOnly.userId].some(id=>id===fixture.userId)
 return {fixture,refusal,title:refusal
  ? `${role}: real sign-in refuses customer context and dashboard navigation without eligibility`
  : `${role}: reaches the correct landing, sees its navigation, and the page does not overflow`}
}

const object=(value:unknown):Record<string,unknown>=>{
 assert.ok(value&&typeof value==='object'&&!Array.isArray(value),'ACTUAL_INCIDENT_OBJECT_REQUIRED')
 return value as Record<string,unknown>
}
/** Validate the real filtered-list receipt, not a role-derived blanket denial or empty success facade. */
export function assertEmptyCurrentIncidentListing(value:unknown){
 let row=object(value)
 for(let depth=0;depth<3&&row.scope===undefined;depth++)row=object(row.data)
 assert.deepEqual(Object.keys(row).sort(),['data','pagination','scope'])
 assert.equal(row.scope,'current_restricted_case_authority','CURRENT_INCIDENT_ROW_SCOPE_REQUIRED')
 assert.deepEqual(row.data,[],'NO_CORE_FIXTURE_INCIDENT_ENTITLEMENT_EXPECTED')
 assert.deepEqual(row.pagination,{page:1,limit:50,total:0,totalPages:0},'ACTUAL_EMPTY_SCOPED_COUNT_REQUIRED')
 return row.scope
}
