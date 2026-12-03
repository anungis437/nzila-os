import {beforeAll,afterAll,describe,it,expect} from 'vitest'
import {PGlite} from '@electric-sql/pglite'
import {generateDrizzleJson,generateMigration} from 'drizzle-kit/api'
import {getTableConfig} from 'drizzle-orm/pg-core'
import {authMfaTotp,authMfaChallenges,userManagementSchema} from '../../../../packages/db/src/schema/auth'
import {FIXTURE_MFA_SNAPSHOT_SQL,assertFixtureMfaPreserved,type FixtureMfaSnapshot} from '../../scripts/bootstrap-v2/fixture-mfa-preservation'

describe('actual source-shaped MFA preservation storage facet, no served authentication claim',()=>{
 const engine=new PGlite(),who=['source-mfa-login','source-mfa-unrelated'],logged=new Set([who[0]])
 const snapshot=async()=>(await engine.query<FixtureMfaSnapshot>(FIXTURE_MFA_SNAPSHOT_SQL,[who])).rows
 beforeAll(async()=>{
  for(const sql of await generateMigration(generateDrizzleJson({}),generateDrizzleJson({userManagementSchema,authMfaTotp,authMfaChallenges})))await engine.exec(sql)
  await engine.query(`INSERT INTO user_management.mfa_totp(user_id,secret_encrypted,recovery_codes_hashed,enabled_at,created_at,updated_at)
   SELECT user_id,'synthetic-encrypted','["synthetic-recovery-digest"]','2026-11-29T12:00Z','2026-11-29T12:00Z','2026-11-29T12:00Z' FROM unnest($1::text[]) fixture(user_id)`,[who])
 })
 afterAll(async()=>{await engine.close()})
 const used=async()=>{
  await engine.query("UPDATE user_management.mfa_totp SET last_used_at='2026-11-30T12:00Z',updated_at='2026-11-30T12:00Z' WHERE user_id=$1",[who[0]])
  await engine.query("INSERT INTO user_management.mfa_challenges(user_id,token_hash,method,expires_at,consumed_at) VALUES($1,'synthetic-storage-challenge','totp','2026-12-01T12:00Z','2026-11-30T12:00Z')",[who[0]])
 }
 it('covers every current source MFA column and preserves the old full-row fingerprint counterexample',async()=>{
  expect(getTableConfig(authMfaTotp).columns.map(column=>column.name).sort()).toEqual(['user_id','secret_encrypted','recovery_codes_hashed','enabled_at','disabled_at','last_used_at','created_at','updated_at'].sort())
  await engine.exec('BEGIN')
  try{
   const before=await snapshot(),fullBefore=(await engine.query('SELECT user_id,md5(to_jsonb(m)::text) AS hash FROM user_management.mfa_totp m ORDER BY user_id')).rows
   await used()
   const after=await snapshot(),fullAfter=(await engine.query('SELECT user_id,md5(to_jsonb(m)::text) AS hash FROM user_management.mfa_totp m ORDER BY user_id')).rows
   expect(fullAfter).not.toEqual(fullBefore)
   expect(()=>assertFixtureMfaPreserved(before,after,logged)).not.toThrow()
  }finally{await engine.exec('ROLLBACK')}
 })
 it('rejects changes to identity, encrypted secret, enrollment, recovery and original creation facts',async()=>{
  const updates=["user_id='changed-identity'","secret_encrypted='changed-secret'","recovery_codes_hashed='[]'","enabled_at=NULL","disabled_at='2026-11-30T12:00Z'","created_at='2026-11-28T12:00Z'"]
  for(const update of updates){
   await engine.exec('BEGIN')
   try{const before=await snapshot();await used();await engine.query(`UPDATE user_management.mfa_totp SET ${update} WHERE user_id=$1`,[who[0]]);
    const after=await snapshot();expect(()=>assertFixtureMfaPreserved(before,after,logged)).toThrow('MFA_CREDENTIAL_ENROLLMENT_RECOVERY_OR_IDENTITY_CHANGED')
   }finally{await engine.exec('ROLLBACK')}
  }
 })
 it('keeps an unknown future source field in the fingerprint',async()=>{
  await engine.exec("ALTER TABLE user_management.mfa_totp ADD COLUMN source_future_fact text DEFAULT 'original'")
  await engine.exec('BEGIN')
  try{const before=await snapshot();await used();await engine.query("UPDATE user_management.mfa_totp SET source_future_fact='changed' WHERE user_id=$1",[who[0]]);const after=await snapshot();expect(()=>assertFixtureMfaPreserved(before,after,logged)).toThrow('MFA_CREDENTIAL_ENROLLMENT_RECOVERY_OR_IDENTITY_CHANGED')}
  finally{await engine.exec('ROLLBACK')}
 })
 it('refuses a timestamp change without a newly consumed TOTP challenge and refuses regression',async()=>{
  await engine.exec('BEGIN')
  try{const before=await snapshot();await engine.query("UPDATE user_management.mfa_totp SET last_used_at='2026-11-30T12:00Z',updated_at='2026-11-30T12:00Z' WHERE user_id=$1",[who[0]]);const after=await snapshot();expect(()=>assertFixtureMfaPreserved(before,after,logged)).toThrow('ACTUAL_NEW_CONSUMED_TOTP_CHALLENGE_REQUIRED')}
  finally{await engine.exec('ROLLBACK')}
  for(const field of ['last_used_at','updated_at']){
   await engine.exec('BEGIN')
   try{
    if(field==='last_used_at')await engine.query("UPDATE user_management.mfa_totp SET last_used_at='2026-11-29T12:00Z' WHERE user_id=$1",[who[0]])
    const before=await snapshot();await used();await engine.query(`UPDATE user_management.mfa_totp SET ${field}='2026-11-28T12:00Z' WHERE user_id=$1`,[who[0]])
    const after=await snapshot();expect(()=>assertFixtureMfaPreserved(before,after,logged)).toThrow(field==='updated_at'?'MFA_UPDATED_TIME_REGRESSED':'MFA_LAST_USED_TIME_REGRESSED')
   }finally{await engine.exec('ROLLBACK')}
  }
 })
 it('does not permit usage changes for an actor that did not actually log in',async()=>{
  await engine.exec('BEGIN')
  try{const before=await snapshot();await used();await engine.query("UPDATE user_management.mfa_totp SET last_used_at='2026-11-30T12:00Z',updated_at='2026-11-30T12:00Z' WHERE user_id=$1",[who[1]]);const after=await snapshot();expect(()=>assertFixtureMfaPreserved(before,after,logged)).toThrow('UNRELATED_MFA_USAGE_CHANGED')}
  finally{await engine.exec('ROLLBACK')}
 })
})
