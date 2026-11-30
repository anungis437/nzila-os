/** Filesystem isolation only; these records issue no encryption or provider authority. */
import {mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {afterEach,expect,it,vi} from 'vitest'
import {createKeyAuthorityTestEvidence,KEY_AUTHORITY_TEST_EVIDENCE_ENV} from './key-authority-test-evidence'
import {root} from './source'
const owned:string[]=[]
afterEach(()=>{vi.unstubAllEnvs();for(const directory of owned.splice(0))rmSync(directory,{recursive:true,force:true})})
it('keeps default receipt and temporary state outside checkout with private filesystem modes',()=>{
 vi.stubEnv(KEY_AUTHORITY_TEST_EVIDENCE_ENV,undefined)
 const evidence=createKeyAuthorityTestEvidence('ue-v2-local-vault-accepted');owned.push(evidence.directory)
 const relative=path.relative(root,evidence.directory);expect(relative.startsWith('..'+path.sep)).toBe(true)
 expect(statSync(evidence.directory).mode&0o777).toBe(0o700);expect(statSync(evidence.state).mode&0o777).toBe(0o700)
 evidence.writeReceipt({classification:'CONTROL_ONLY_NOT_PROVIDER_AUTHORITY',cleanup:{ownedStateRemoved:false}})
 expect(statSync(evidence.receipt).mode&0o777).toBe(0o600)
 expect(JSON.parse(readFileSync(evidence.receipt,'utf8'))).toEqual({classification:'CONTROL_ONLY_NOT_PROVIDER_AUTHORITY',cleanup:{ownedStateRemoved:false}})
})
it('retains separately named fresh receipts in an explicit outside-checkout destination and never overwrites one',()=>{
 const parent=mkdtempSync(path.join(tmpdir(),'ue-key-evidence-control-'));owned.push(parent)
 const destination=path.join(parent,'retained');vi.stubEnv(KEY_AUTHORITY_TEST_EVIDENCE_ENV,destination)
 const first=createKeyAuthorityTestEvidence('ue-v2-production-key-authority-absent'),second=createKeyAuthorityTestEvidence('ue-v2-production-key-authority-absent')
 expect(path.dirname(first.directory)).toBe(path.dirname(second.directory));expect(first.directory).not.toBe(second.directory)
 expect(path.basename(first.receipt)).toBe('ue-v2-production-key-authority-absent.json')
 first.writeReceipt({run:1});second.writeReceipt({run:2});expect(()=>first.writeReceipt({run:3})).toThrow()
 expect(JSON.parse(readFileSync(first.receipt,'utf8'))).toEqual({run:1});expect(JSON.parse(readFileSync(second.receipt,'utf8'))).toEqual({run:2})
})
it('refuses relative and source-checkout destinations including a symlink alias before creating fixture state',()=>{
 const parent=mkdtempSync(path.join(tmpdir(),'ue-key-evidence-control-'));owned.push(parent)
 const alias=path.join(parent,'source-alias');symlinkSync(root,alias)
 for(const destination of ['relative-output',root,path.join(root,'artifacts','unapproved-fresh-proof'),path.join(alias,'unapproved-fresh-proof')]){
  vi.stubEnv(KEY_AUTHORITY_TEST_EVIDENCE_ENV,destination);expect(()=>createKeyAuthorityTestEvidence('ue-v2-local-vault-revoked')).toThrow()
 }
 expect(existsSync(path.join(root,'unapproved-fresh-proof'))).toBe(false)
})
it('refuses undeclared evidence names rather than accepting arbitrary output paths',()=>{
 expect(()=>createKeyAuthorityTestEvidence('../unreviewed-receipt')).toThrow('UE_KEY_AUTHORITY_TEST_EVIDENCE_NAME_REQUIRED')
})
