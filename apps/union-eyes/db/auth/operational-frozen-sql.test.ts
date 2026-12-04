/** Runtime packages exact immutable source bytes; original migrations remain authority. */
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import path from 'node:path'
import {it,expect} from 'vitest'
import frozenSql from './operational-frozen-sql.json'
import {root} from '../../scripts/bootstrap-v2/source'
import {OPERATIONAL_SQL_PATH,OPERATIONAL_SQL_SHA256,OPERATIONAL_RLS_PATH,OPERATIONAL_RLS_V7_SHA256,compileOperationalDiagnosticsSql} from './operational-controls-authority'
import {SUPPORT_GRANT_DIAGNOSTIC_BODY} from './support-grant-authority'
const sha=(s:string)=>createHash('sha256').update(s).digest('hex')
it('packages byte-identical original0109 and0080 source with their unchanged reviewed digests',()=>{
 expect(frozenSql.version).toBe('UE_OPERATIONAL_FROZEN_SQL/1')
 for(const [key,file,digest] of [['platform0109',OPERATIONAL_SQL_PATH,OPERATIONAL_SQL_SHA256],['cache0080',OPERATIONAL_RLS_PATH,OPERATIONAL_RLS_V7_SHA256]] as const){
  expect(frozenSql[key]).toBe(readFileSync(path.join(root,file),'utf8'));expect(sha(frozenSql[key])).toBe(digest)
 }
})
it('retains the same marked diagnostic source and protocol-version closure',()=>{
 expect(compileOperationalDiagnosticsSql()).toBe(frozenSql.platform0109.split('-- BEGIN OPERATIONAL_DIAGNOSTIC_AUTHORITY_PROGRAM')[1].split('-- END OPERATIONAL_DIAGNOSTIC_AUTHORITY_PROGRAM')[0])
 expect(SUPPORT_GRANT_DIAGNOSTIC_BODY).toContain('g.authority_protocol_version IS DISTINCT FROM 1')
})
it('keeps all SQL bytes in a JSON module and the native parser external to the server bundle',()=>{
 const config=readFileSync(path.join(root,'apps/union-eyes/next.config.ts'),'utf8')
 expect(config.match(/serverExternalPackages:[\s\S]*?\n  \],/)?.[0]).toContain("'libpg-query'")
 for(const file of ['operational-controls-authority.ts','support-grant-authority.ts']){
  const text=readFileSync(path.join(root,'apps/union-eyes/db/auth',file),'utf8');expect(text).toContain("from './operational-frozen-sql.json'")
  expect(text).not.toContain('readFileSync(new URL(')
 }
})
