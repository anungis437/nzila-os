/** Test receipts and ephemeral SDK state never write into the source checkout.
 * Explicit retained evidence remains local test evidence, never custody authority. */
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {root} from './source'
export const KEY_AUTHORITY_TEST_EVIDENCE_ENV='UE_V2_KEY_AUTHORITY_TEST_EVIDENCE_DIR'
const names=new Set(['ue-v2-local-vault-accepted','ue-v2-local-vault-revoked','ue-v2-local-vault-untrusted-tls',
 'ue-v2-production-key-authority-absent','ue-v2-production-key-authority-fallback-refused'])
function canonicalDestination(directory:string){
 let existing=path.resolve(directory)
 const remaining:string[]=[]
 while(!existsSync(existing)){remaining.unshift(path.basename(existing));const parent=path.dirname(existing);assert.notEqual(parent,existing);existing=parent}
 return path.join(realpathSync(existing),...remaining)
}
export function createKeyAuthorityTestEvidence(name:string){
 assert.ok(names.has(name),'UE_KEY_AUTHORITY_TEST_EVIDENCE_NAME_REQUIRED')
 const configured=process.env[KEY_AUTHORITY_TEST_EVIDENCE_ENV]
 if(configured!==undefined)assert.ok(configured.length>0&&path.isAbsolute(configured),'UE_KEY_AUTHORITY_TEST_EVIDENCE_ABSOLUTE_DIRECTORY_REQUIRED')
 const base=canonicalDestination(configured??tmpdir()),checkout=realpathSync(root),relative=path.relative(checkout,base)
 assert.ok(relative!==''&&(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)),
  'UE_KEY_AUTHORITY_TEST_EVIDENCE_OUTSIDE_CHECKOUT_REQUIRED')
 mkdirSync(base,{recursive:true,mode:0o700})
 const directory=mkdtempSync(path.join(base,name+'-')),state=path.join(directory,'state'),receipt=path.join(directory,name+'.json')
 mkdirSync(state,{mode:0o700})
 return {directory,state,receipt,writeReceipt(record:Readonly<Record<string,unknown>>){
  writeFileSync(receipt,JSON.stringify(record,null,2)+'\n',{encoding:'utf8',mode:0o600,flag:'wx'})
 }}
}
