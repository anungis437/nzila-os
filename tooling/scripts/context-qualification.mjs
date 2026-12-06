#!/usr/bin/env node
import {execFileSync, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {REQUIRED_CHECKS, REPO_CHECKS, summarizeQualification} from './context-qualification-core.mjs'
const scripts='tooling/scripts/'
const suites=['inventory','plan','drift','contracts','assurance','retrieve','structure','knowledge','handoff','qualification']
const digest=b=>createHash('sha256').update(b).digest('hex')
const git=(cwd,args)=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:128*1024*1024})
const head=cwd=>git(cwd,['rev-parse','--verify','HEAD^{commit}']).trim()
const clean=cwd=>git(cwd,['status','--porcelain=v1','-z','--untracked-files=all']).length===0
export function qualify(cwd,{repoChecks=false}={}) {
  const root=git(cwd,['rev-parse','--show-toplevel']).trim()
  if(resolve(cwd)!==resolve(root))throw Error('Run from repository root')
  const candidate=head(root), initialClean=clean(root)
  if(!initialClean)throw Error('Clean candidate checkout required; preserve existing changes')
  const evidenceDir=mkdtempSync(join(tmpdir(),'nzila-icm-qualification-'))
  const node=process.execPath
  const commands=[
    ['skills',node,[scripts+'check-agent-skills.mjs']],
    ['regression',node,['--test',...suites.map(s=>scripts+'context-'+s+'.test.mjs')]],
    ['assurance',node,[scripts+'context-assurance.mjs',candidate],true],
    ['structure',node,[scripts+'context-structure.mjs',candidate],true],
    ['knowledge',node,[scripts+'context-knowledge.mjs',candidate],true]
  ]
  if(repoChecks)commands.push(...REPO_CHECKS.map((id,i)=>[id,'pnpm',[['lint','typecheck','test:fast','validate:docs','governance:audit'][i]]]))
  if(commands.map(c=>c[0]).join(',')!==[...REQUIRED_CHECKS,...(repoChecks?REPO_CHECKS:[])].join(','))throw Error('Check registry mismatch')
  const checks=[]
  for(const [id,command,args,json] of commands){
    if(head(root)!==candidate||!clean(root)){checks.push({id,status:'NOT_RUN',reason:'CANDIDATE_OR_WORKTREE_CHANGED'});continue}
    const start=Date.now(),result=spawnSync(command,args,{cwd:root,timeout:repoChecks?600000:180000,maxBuffer:128*1024*1024})
    const stdout=result.stdout??Buffer.alloc(0),stderr=result.stderr??Buffer.alloc(0)
    writeFileSync(join(evidenceDir,id+'.stdout'),stdout,{mode:0o600})
    writeFileSync(join(evidenceDir,id+'.stderr'),stderr,{mode:0o600})
    let bound=true
    if(json&&result.status===0){try{const p=JSON.parse(stdout.toString('utf8'));bound=p.commit===candidate&&p.qualification==='NOT_PROVEN'&&p.authority==='discovery-only'}catch{bound=false}}
    const unchanged=head(root)===candidate&&clean(root)
    checks.push({id,candidate,command,args,exitCode:result.status,signal:result.signal??null,errorCode:result.error?.code??null,durationMs:Date.now()-start,stdoutSha256:digest(stdout),stderrSha256:digest(stderr),status:result.status===0&&!result.error&&bound&&unchanged?'PASS':'FAIL',metadataBound:bound,worktreeUnchanged:unchanged})
  }
  const report={schemaVersion:1,...summarizeQualification({candidate,finalHead:head(root),initialClean,finalClean:clean(root),checks,repoChecks}),checks}
  writeFileSync(join(evidenceDir,'report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600})
  return {report,evidenceDir}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const args=process.argv.slice(2)
    if(args.length>1||(args.length===1&&args[0]!=='--repo-checks'))throw Error('Usage: node tooling/scripts/context-qualification.mjs [--repo-checks]')
    const {report,evidenceDir}=qualify(process.cwd(),{repoChecks:args.includes('--repo-checks')})
    console.log(JSON.stringify({candidate:report.candidate,localExecution:report.localExecution,qualification:report.qualification,missing:report.missing,failed:report.failed,reasons:report.reasons,privateEvidenceDirectory:evidenceDir},null,2))
    if(report.localExecution!=='PASS')process.exitCode=2
  }catch(error){console.error('Qualification execution failed: '+error.message);process.exitCode=1}
}
