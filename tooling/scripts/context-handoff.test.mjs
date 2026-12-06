import test from 'node:test'
import assert from 'node:assert/strict'
import {PROFILES,profile,validateIntent,policyMetadata,makeReceipt,evaluateResume} from './context-handoff-core.mjs'
const a='a'.repeat(40),b='b'.repeat(40),entry=(sha=a)=>({mode:'100644',sha})
function fixture(){
 const intent={host:'codex',selector:'context-convergence',register:'docs/register.md',workstream:'icm',nextActionId:'batch-05',targets:['apps/demo/src/new.ts']}
 const entries=new Map([['AGENTS.md',entry()],['CLAUDE.md',entry()],['.agents/skills/nzila-context-convergence/SKILL.md',entry()],['apps/demo/AGENTS.md',entry()],['apps/demo/CLAUDE.md',entry()],['.cursor/rules/local.mdc',entry()]])
 const snapshot={commit:a,route:'context-convergence',host:'generic',sources:[{path:'AGENTS.md',mode:'100644',blob:a}],register:{path:intent.register,mode:'100644',blob:a}}
 const receipt=makeReceipt(intent,a,snapshot,policyMetadata(entries,'codex',intent.targets),[{path:'docs/control.json',mode:'100644',blob:a}])
 const working={head:a,dirty:false,remote:a}
 return{intent,entries,snapshot,receipt,working,run(current=receipt,state=working){return evaluateResume(receipt,receipt,current,state)}}
}
test('eight explicit host profiles; unknown refused',()=>{assert.equal(Object.keys(PROFILES).length,8);assert.throws(()=>profile('unknown'))})
test('metadata match never grants execution',()=>{const r=fixture().run();assert.equal(r.status,'METADATA_MATCH');assert.equal(r.executionAllowed,false);assert.equal(r.qualification,'NOT_PROVEN')})
test('target ancestor policy and Cursor rules surfaced',()=>{const f=fixture();assert.ok(f.receipt.policies.some(r=>r.path==='apps/demo/CLAUDE.md'));assert.ok(policyMetadata(f.entries,'cursor',f.intent.targets).some(r=>r.path==='.cursor/rules/local.mdc'))})
test('commands, claimed authority and traversal rejected',()=>{const f=fixture();assert.throws(()=>validateIntent({...f.intent,command:'deploy'}));assert.throws(()=>validateIntent({...f.intent,approved:true}));assert.throws(()=>validateIntent({...f.intent,targets:['../escape']}))})
test('nonregular policies and root mismatch rejected',()=>{const f=fixture();f.entries.set('apps/demo/AGENTS.md',{mode:'120000',sha:a});assert.throws(()=>policyMetadata(f.entries,'codex',f.intent.targets));f.entries.set('apps/demo/AGENTS.md',entry());f.entries.set('CLAUDE.md',entry(b));assert.throws(()=>policyMetadata(f.entries,'codex',f.intent.targets))})
test('tampered receipt rejected',()=>{const f=fixture();assert.throws(()=>evaluateResume({...f.receipt,commit:b},f.receipt,f.receipt,f.working))})
test('dirty and unverified or stale remote held',()=>{const f=fixture();for(const [state,reason] of [[{dirty:true},'DIRTY_WORKTREE_PRESERVE'],[{remote:null},'REMOTE_HEAD_UNVERIFIED'],[{remote:b},'REMOTE_CANDIDATE_MISMATCH']])assert.ok(f.run(f.receipt,{...f.working,...state}).reasons.includes(reason))})
test('candidate changed requires revalidation',()=>{const f=fixture();const r=f.run({...f.receipt,commit:b,snapshot:{...f.snapshot,commit:b}},{head:b,dirty:false,remote:b});assert.ok(r.reasons.includes('CANDIDATE_CHANGED_REVALIDATE'))})
test('cross-host policy review mandatory',()=>{const f=fixture();const r=f.run({...f.receipt,intent:{...f.intent,host:'cursor'},policies:policyMetadata(f.entries,'cursor',f.intent.targets)});assert.ok(r.reasons.includes('HOST_CHANGED_POLICY_REVIEW'));assert.ok(r.policyChanges.length)})
test('register drift exposed; action substitution refused',()=>{const f=fixture();assert.equal(f.run({...f.receipt,snapshot:{...f.snapshot,register:{...f.snapshot.register,blob:b}}}).registerChanges.length,1);assert.throws(()=>f.run({...f.receipt,intent:{...f.intent,nextActionId:'other'}}))})
