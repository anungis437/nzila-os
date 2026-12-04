import {describe,it,expect} from 'vitest'
import {OwnedFixtureCleanupError,runOwnedFixtureCleanup} from '../../scripts/bootstrap-v2/owned-fixture-cleanup'

describe('owned fixture cleanup scheduling, no application authority or transport execution',()=>{
 it('finishes each action before starting the next',async()=>{
  const observed:string[]=[]
  await runOwnedFixtureCleanup(['owner','session-one','session-two','office','readback'].map(id=>({id,run:async()=>{
   observed.push(`${id}:start`);await Promise.resolve();observed.push(`${id}:end`)
  }})))
  expect(observed).toEqual(['owner:start','owner:end','session-one:start','session-one:end','session-two:start','session-two:end','office:start','office:end','readback:start','readback:end'])
 })
 it('attempts other sessions, offices and all readback facets after restoration and logout failures',async()=>{
  const observed:string[]=[],restore=new Error('restore refused'),logout=new Error('logout unavailable')
  const actions=['owner','session-one','session-two','office-one','office-two','membership-readback','identity-readback','mfa-readback','session-readback','business-readback']
  let caught:unknown
  try{await runOwnedFixtureCleanup(actions.map(id=>({id,run:async()=>{
   observed.push(id);if(id==='owner')throw restore;if(id==='session-one')throw logout
  }})))}catch(error){caught=error}
  expect(observed).toEqual(actions)
  expect(caught).toBeInstanceOf(OwnedFixtureCleanupError)
  const failure=caught as OwnedFixtureCleanupError
  expect(failure.code).toBe('OWNED_FIXTURE_CLEANUP_FAILED')
  expect(failure.failedActionIds).toEqual(['owner','session-one'])
  expect(failure.errors).toEqual([restore,logout])
  expect(failure.errors[0]).toBe(restore);expect(failure.errors[1]).toBe(logout)
 })
 it('attempts mandate and each rule closure even when own consent and one rule refuse',async()=>{
  const observed:string[]=[],consentFailure={code:'CONSENT_REFUSED'},ruleFailure={code:'RULE_REFUSED'}
  const actions=['consent','mandate','rule-one','rule-two','rule-readback','fixture-close']
  let caught:unknown
  try{await runOwnedFixtureCleanup(actions.map(id=>({id,run:async()=>{
   observed.push(id);if(id==='consent')throw consentFailure;if(id==='rule-one')throw ruleFailure
  }})))}catch(error){caught=error}
  expect(observed).toEqual(actions)
  expect(caught).toBeInstanceOf(OwnedFixtureCleanupError)
  expect((caught as OwnedFixtureCleanupError).failedActionIds).toEqual(['consent','rule-one'])
  expect((caught as OwnedFixtureCleanupError).errors).toEqual([consentFailure,ruleFailure])
 })
 it('never returns success when a final preservation readback fails',async()=>{
  const drift=new Error('original immutable audit changed')
  await expect(runOwnedFixtureCleanup([{id:'logout',run:async()=>undefined},{id:'preservation',run:async()=>{throw drift}}])).rejects.toMatchObject({
   code:'OWNED_FIXTURE_CLEANUP_FAILED',failedActionIds:['preservation'],errors:[drift],
  })
 })
})
