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

import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {execFileSync} from 'node:child_process'
import {capture,resume} from './context-handoff.mjs'

test('real synthetic Git capture, cross-host recovery, dirty and committed drift',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'nzila-handoff-'))
 const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
 const write=(p,v)=>{const path=join(cwd,p);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,v)}
 try{
  git('init','-q');git('config','user.email','fixture@example.invalid');git('config','user.name','Synthetic fixture')
  const d='docs/context-architecture/'
  const controls=['pnpm-workspace.yaml','governance/portfolio/product-catalog.json','packages/platform-contracts/src/registry.ts','tooling/scripts/context-handoff-core.mjs','tooling/scripts/context-handoff.mjs',d+'institutional-map.json',d+'qualification.md',d+'workstreams/continuity-verification.md','docs/architecture/AGENT_TOOL_FABRIC.md','docs/categories/platform-and-operations/ai-dev-agents/agent-operating-model.md']
  for(const p of controls)write(p,'fixture\n')
  for(const p of ['AGENTS.md','CLAUDE.md'])write(p,'root policy\n')
  write('.agents/skills/nzila-context-convergence/SKILL.md','skill\n')
  write(d+'AGENTS.md','router\n')
  write('docs/register.md','register\n')
  write('docs/AGENTS.override.md','source ancestor override\n')
  write('apps/demo/CLAUDE.md','target policy\n')
  write('.cursor/rules/local.mdc','cursor rule\n')
  write(d+'routes.json',JSON.stringify({schemaVersion:1,authority:'discovery-only',routes:[{id:'sample',purpose:'fixture',sources:['docs/register.md']}]}))
  write(d+'processes.json',JSON.stringify({schemaVersion:1,authority:'discovery-only',processes:[{id:'fixture',route:'sample',source:'docs/register.md',boundary:'fixture only',stages:[{id:'01-review',input:'fixture',output:'fixture',check:'fixture'}]}]}))
  git('add','.');git('commit','-qm','baseline')
  const first=git('rev-parse','HEAD')
  const intent={host:'codex',selector:'sample',register:'docs/register.md',workstream:'fixture',nextActionId:'review',targets:['apps/demo/new.ts']}
  const prior=await capture(cwd,intent,first)
  assert.ok(prior.policies.some(p=>p.path==='docs/AGENTS.override.md'))
  assert.ok(prior.policies.some(p=>p.path==='apps/demo/CLAUDE.md'))
  assert.equal((await resume(cwd,prior,'codex',first,first)).status,'METADATA_MATCH')
  const cross=await resume(cwd,prior,'cursor',first,first)
  assert.ok(cross.reasons.includes('HOST_CHANGED_POLICY_REVIEW'))
  assert.ok(cross.policyChanges.some(p=>p.path==='.cursor/rules/local.mdc'))
  write('docs/register.md','dirty change\n')
  assert.ok((await resume(cwd,prior,'codex',first,first)).reasons.includes('DIRTY_WORKTREE_PRESERVE'))
  git('add','.');git('commit','-qm','register updated')
  const second=git('rev-parse','HEAD'),changed=await resume(cwd,prior,'claude',second,second)
  assert.ok(changed.reasons.includes('CANDIDATE_CHANGED_REVALIDATE'))
  assert.ok(changed.registerChanges.length)
  assert.equal(changed.executionAllowed,false)
  await assert.rejects(()=>resume(cwd,{...prior,controls:[]},'claude',second,second))
  assert.equal(git('rev-parse','HEAD'),second)
  assert.equal(git('status','--porcelain'),'')
 }finally{rmSync(cwd,{recursive:true,force:true})}
})
