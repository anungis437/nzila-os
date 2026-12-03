/** Pure source construction and public witness refusal only. Actual SQL installation,
 * data/authority and concurrency are covered by separately bound native receipts. */
import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {parseSql} from '../../scripts/lib/sql-census/parse'
import {CASE_PERSON_IDENTITY_PHASE_CONTEXT_VERSION,compileCasePersonIdentityUpgradeSql,compileCasePersonIdentityReviewedSourceSql,
 compileCasePersonIdentityReviewedPredecessorSourceSql,compileCasePersonIdentityReviewedCurrentSourceSql,
 compileCasePersonIdentityPredecessorAdmissionSql,compileCasePersonIdentityCurrentAdmissionSql} from './case-person-identity-upgrade'
import forward from './case-person-identity-forward-programme.json'
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
async function oneStatement(sql:string){const parsed=await parseSql(sql);if(!parsed.ok)throw Error(parsed.message);expect(parsed.statements).toHaveLength(1)}
it('binds the immutable historical forward independently of the raw migration and exactly matches its reviewed reference source',async()=>{
 const sql=await compileCasePersonIdentityUpgradeSql()
 expect(hash(sql)).toBe(forward.sha256)
 expect(sql).toBe(await compileCasePersonIdentityReviewedSourceSql())
 await oneStatement(sql)
})
it('keeps authoring predecessor admission before feature DDL and current metadata free of mutation/probes',async()=>{
 const before=await compileCasePersonIdentityReviewedPredecessorSourceSql(),current=await compileCasePersonIdentityReviewedCurrentSourceSql()
 expect(before).not.toMatch(/^\s*EXECUTE\s/m)
 expect(before).toContain('CASE_PERSON_PRELEASE_EXTERNAL_MEMBERSHIP_DIFFERS')
 const executable=current.replace(/'(?:''|[^'])*'/gs,"''").replace(/--[^\n]*/g,'')
 expect(executable).not.toMatch(/\b(?:CREATE|ALTER|DROP|GRANT|REVOKE|UPDATE|INSERT|DELETE|TRUNCATE)\s+(?:POLICY|FUNCTION|TABLE|ON|INTO|FROM)/)
 expect(current).not.toContain('ue_case_person_adoption_probe')
 expect(current).toContain('CASE_PERSON_COMPLETE_PRIOR_READER_POLICY_CONTEXT_DIFFERS')
 expect(current).toContain('ue_case_person_projection_read_v1')
 await oneStatement(before)
 await oneStatement(current)
})
it('refuses absent, fabricated and serialized phase objects at both public caller boundaries',async()=>{
 expect(CASE_PERSON_IDENTITY_PHASE_CONTEXT_VERSION).toBe('UE_SOURCE_VERIFIED_MIGRATION_PHASE/1')
 for(const phase of [undefined,{},JSON.parse(JSON.stringify({version:CASE_PERSON_IDENTITY_PHASE_CONTEXT_VERSION,journals:[],ledger:{rowCount:0,sha256:'a'.repeat(64)}}))]){
  await expect(compileCasePersonIdentityPredecessorAdmissionSql(phase)).rejects.toThrow('MIGRATION_PHASE_LIVE_SOURCE_WITNESS_REQUIRED')
  await expect(compileCasePersonIdentityCurrentAdmissionSql(phase)).rejects.toThrow('MIGRATION_PHASE_LIVE_SOURCE_WITNESS_REQUIRED')
 }
})
