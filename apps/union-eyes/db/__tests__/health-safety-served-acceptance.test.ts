/** Result/receipt refusal rules only. These tests start no browser, server or database. */
import {describe,it,expect,vi} from 'vitest'
import {HEALTH_SAFETY_SERVED_PROFILES,HEALTH_SAFETY_SERVED_CHECKS,healthSafetyServedPassed,assertHealthSafetySubmissionReceipt,launchHealthSafetyServedBrowser,type HealthSafetyServedResult} from '../../scripts/bootstrap-v2/health-safety-served-acceptance'

function allObserved():HealthSafetyServedResult{return {
 status:'PASS',setup:'PASS',externalRequestsBlocked:0,browserErrors:0,serverErrors:0,cleanup:{contextsClosed:true,browserClosed:true,errors:[]},limitations:[],
 profiles:HEALTH_SAFETY_SERVED_PROFILES.map(profile=>({...profile,status:'PASS',checks:HEALTH_SAFETY_SERVED_CHECKS.map(name=>({name,status:'PASS'}))})),
}}
const base={id:'e2b5f745-ad83-40ea-9997-4688a9ec428d',incidentNumber:'SYNTHETIC-1',submitted:true,caseBound:false,reportingMode:'attributed',followup:{id:'13f9c620-303f-42f8-8428-491836509cf2',authorityState:'authority_pending',ownerAssigned:false,acknowledged:false}}
const envelope=(receipt:unknown)=>({data:{scope:'submission_receipt',receipt}})
describe('served H&S evidence cannot turn preparation or metadata into authority',()=>{
 it('passes the reviewed Chrome channel and isolated temporary environment to the actual launch transport',async()=>{
  const controlled=new Error('No browser is started by this transport control')
  const launch=vi.fn().mockRejectedValue(controlled)
  await expect(launchHealthSafetyServedBrowser({launch},'/tmp/owned-hs-browser-control')).rejects.toBe(controlled)
  expect(launch).toHaveBeenCalledExactlyOnceWith({channel:'chrome',headless:true,env:{HOME:'/tmp/owned-hs-browser-control',TMPDIR:'/tmp/owned-hs-browser-control',TMP:'/tmp/owned-hs-browser-control',TEMP:'/tmp/owned-hs-browser-control',...(process.env.PATH?{PATH:process.env.PATH}:{})}})
  const [options]=launch.mock.calls[0]
  expect(options).not.toHaveProperty('executablePath')
  expect(options.env).not.toHaveProperty('DATABASE_URL')
  expect(options.env).not.toHaveProperty('AUTH_DATABASE_URL')
 })
 it('requires every exact English/French host and check multiplicity',()=>{
  expect(healthSafetyServedPassed(allObserved())).toBe(true)
  const missing=allObserved();missing.profiles.pop();expect(healthSafetyServedPassed(missing)).toBe(false)
  const duplicate=allObserved();duplicate.profiles[1]={...duplicate.profiles[0]};expect(healthSafetyServedPassed(duplicate)).toBe(false)
  const wrongHost=allObserved();wrongHost.profiles[0].host='standalone';expect(healthSafetyServedPassed(wrongHost)).toBe(false)
  const omitted=allObserved();omitted.profiles[0].checks.pop();expect(healthSafetyServedPassed(omitted)).toBe(false)
  const substituted=allObserved();substituted.profiles[0].checks[1]={...substituted.profiles[0].checks[0]};expect(healthSafetyServedPassed(substituted)).toBe(false)
 })
 it('refuses unexecuted setup/checks, browser failures and incomplete cleanup',()=>{
  const pending=allObserved();pending.profiles[0].checks[0].status='UNEXECUTED';expect(healthSafetyServedPassed(pending)).toBe(false)
  const setup=allObserved();setup.setup='UNEXECUTED';expect(healthSafetyServedPassed(setup)).toBe(false)
  for(const field of ['externalRequestsBlocked','browserErrors','serverErrors'] as const){const failed=allObserved();failed[field]=1;expect(healthSafetyServedPassed(failed)).toBe(false)}
  const open=allObserved();open.cleanup.contextsClosed=false;expect(healthSafetyServedPassed(open)).toBe(false)
  const error=allObserved();error.cleanup.errors.push('CONTEXT_CLOSE_FAILED');expect(healthSafetyServedPassed(error)).toBe(false)
 })
 it('accepts the actual redacted unbound receipt without treating it as handling authority',()=>{
  expect(assertHealthSafetySubmissionReceipt(envelope(base),false).id).toBe(base.id)
  for(const field of ['ownerAssigned','acknowledged'] as const)expect(()=>assertHealthSafetySubmissionReceipt(envelope({...base,followup:{...base.followup,[field]:true}}),false)).toThrow()
  expect(()=>assertHealthSafetySubmissionReceipt(envelope({...base,followup:{...base.followup,authorityState:'resolved'}}),false)).toThrow()
 })
 it('refuses medical/report content and extra provenance in a receipt',()=>{
  for(const field of ['description','reportedByName','witnessNames','medical','caseId'])expect(()=>assertHealthSafetySubmissionReceipt(envelope({...base,[field]:'protected'}),false)).toThrow()
  expect(()=>assertHealthSafetySubmissionReceipt(envelope({...base,followup:{...base.followup,reporterUserId:'hidden'}}),false)).toThrow()
 })
 it('requires the actual selected attributed binding and no synthetic queue receipt',()=>{
  const {followup:_followup,...bound}=base
  expect(assertHealthSafetySubmissionReceipt(envelope({...bound,caseBound:true}),true).caseBound).toBe(true)
  expect(()=>assertHealthSafetySubmissionReceipt(envelope(base),true)).toThrow()
  expect(()=>assertHealthSafetySubmissionReceipt(envelope({...base,caseBound:true}),true)).toThrow()
  expect(()=>assertHealthSafetySubmissionReceipt(envelope({...bound,caseBound:true,reportingMode:'anonymous'}),true)).toThrow()
 })
})
