/** Source fixture and response controls only; no HTTP, database or browser execution. */
import {describe,it,expect} from 'vitest'
import {STAKEHOLDER_ORDER} from '../../e2e/helpers/role-fixtures'
import {stakeholderNavigationCase,assertEmptyCurrentIncidentListing} from '../../e2e/helpers/selected-runtime-contract'
const receipt=()=>({scope:'current_restricted_case_authority',data:[],pagination:{page:1,limit:50,total:0,totalPages:0}})
describe('selected runtime preparation boundaries',()=>{
 it('retains nine stakeholder identities with exactly two honest customer-context refusal cases',()=>{
  const all=STAKEHOLDER_ORDER.map(role=>stakeholderNavigationCase(role,true))
  expect(all).toHaveLength(9)
  expect(all.filter(row=>row.refusal).map(row=>row.fixture.key).sort()).toEqual(['governance','platform'])
  expect(all.filter(row=>!row.refusal)).toHaveLength(7)
  expect(new Set(all.map(row=>row.title)).size).toBe(9)
  for(const row of all)expect(row.title).toContain(row.refusal?'real sign-in refuses customer context':'reaches the correct landing')
  expect(all.length*3).toBe(27)
 })
 it('preserves the existing unselected legacy fixture labels and never treats its role as canonical authority',()=>{
  for(const role of STAKEHOLDER_ORDER){const row=stakeholderNavigationCase(role,false);expect(row.refusal).toBe(false);expect(row.title).toBe(`${role}: reaches the correct landing, sees its navigation, and the page does not overflow`)}
 })
 it('accepts only the actual filtered empty-list receipt through the standard framework envelope',()=>{
  expect(assertEmptyCurrentIncidentListing({success:true,data:receipt()})).toBe('current_restricted_case_authority')
  expect(assertEmptyCurrentIncidentListing(receipt())).toBe('current_restricted_case_authority')
 })
 it.each(['unscoped','clinical row','invented count','extra clinical field','missing pagination'])('refuses %s HTTP200 as the expected empty scoped result',change=>{
  const value:Record<string,unknown>=receipt()
  if(change==='unscoped')value.scope='all_organization_incidents'
  if(change==='clinical row')value.data=[{id:'private',injuredPersonName:'must not be accepted'}]
  if(change==='invented count')value.pagination={page:1,limit:50,total:1,totalPages:1}
  if(change==='extra clinical field')value.injuredPersonName='must not be accepted'
  if(change==='missing pagination')delete value.pagination
  expect(()=>assertEmptyCurrentIncidentListing({success:true,data:value})).toThrow()
 })
})
