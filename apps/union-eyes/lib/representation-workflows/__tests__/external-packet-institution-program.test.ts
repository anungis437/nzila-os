/** Actual SQL encoding/constructor syntax on disposable PGlite. No institutional
 * adoption, private table read, session authority or native qualification claim. */
import {PGlite} from '@electric-sql/pglite'
import {expect,it} from 'vitest'
import {canonicalPythonJson} from '@/lib/audit/canonical-audit-chain'
import {sha256Of} from '../packet-digest'
import {compileExternalPacketInstitutionSql,EXTERNAL_PACKET_INSTITUTION_FUNCTIONS} from '../external-packet-institution-program'
async function fixture(){
 const db=new PGlite()
 await db.exec(`CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT;CREATE ROLE nzila_auth_org_authority_reader NOLOGIN NOINHERIT;
  CREATE ROLE union_eyes_runtime NOLOGIN NOINHERIT;CREATE ROLE union_eyes_system NOLOGIN NOINHERIT;
  GRANT USAGE,CREATE ON SCHEMA public TO ue_external_packet_reader;`)
 await db.exec(compileExternalPacketInstitutionSql())
 await db.exec('REVOKE CREATE ON SCHEMA public FROM ue_external_packet_reader;SET ROLE ue_external_packet_reader')
 return db
}
it('matches the exact distinct packet and audit encodings including non-BMP UTF16 key order and Unicode/control strings',async()=>{
 const db=await fixture();try{
  for(const value of [null,true,0,123,{nested:['é','line\nquote"slash\\',null,false,7],a:'\u2028'},
   {'\uE000':'BMP sorts after the surrogate pair in JS','😀':'non-BMP',quote:'\b\t\r\f'}]){
   const row=(await db.query<{compact_hash:string;python:string}>(`SELECT encode(sha256(convert_to(public.ue_external_packet_compact_json_v1($1::jsonb),'UTF8')),'hex') compact_hash,
    public.ue_external_packet_json_v1($1::jsonb) python`,[JSON.stringify(value)])).rows[0]
   expect(row.compact_hash).toBe(sha256Of(value));expect(row.python).toBe(canonicalPythonJson(value))
  }
 }finally{await db.close()}
})
it('refuses unsupported source numbers and raw runtime execution instead of weakening private helper grants',async()=>{
 const db=await fixture();try{
  for(const value of ['0.5','9007199254740992'])await expect(db.query('SELECT public.ue_external_packet_compact_json_v1($1::jsonb)',[value])).rejects.toMatchObject({code:'22023'})
  await db.exec('RESET ROLE;SET ROLE union_eyes_runtime')
  await expect(db.query("SELECT public.ue_external_packet_compact_json_v1('{}'::jsonb)")).rejects.toMatchObject({code:'42501'})
 }finally{await db.close()}
})
it('keeps packet institution proof on its distinct purpose and bounded standing bridges without old authentication grants',()=>{
 const office=EXTERNAL_PACKET_INSTITUTION_FUNCTIONS.find(fn=>fn.name==='ue_external_packet_office_valid_v1')!
 expect(office.body).toContain('external_packet[.]authorize')
 expect(office.body).not.toContain('external_resource_read')
 expect(office.body).not.toContain('live_membership')
 expect(office.body).not.toContain('ue_authority_membership_rows')
 const sql=compileExternalPacketInstitutionSql()
 expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION user_management\./)
 expect(EXTERNAL_PACKET_INSTITUTION_FUNCTIONS.filter(fn=>fn.callers.includes('nzila_auth_org_authority_reader')).map(fn=>fn.name)).toEqual(['ue_external_packet_authorizer_scope_v1'])
})
