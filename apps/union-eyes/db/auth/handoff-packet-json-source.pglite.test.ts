/** Actual pure SQL encoding against the independent JavaScript number oracle.
 * Both PGlite and owned native PG16 run the same cases; no authority is faked. */
import {afterAll,beforeAll,expect,it} from 'vitest'
import {caseDomainFixture} from '../__tests__/case-primary-domain-testkit'
import {compileHandoffPacketJsonSql,HANDOFF_PACKET_JSON_CATALOG_QUERY,HANDOFF_PACKET_JSON_FUNCTIONS,handoffPacketJsonViolations} from './handoff-packet-json-source'
import {sha256Of} from '../../lib/representation-workflows/packet-digest'
let f:Awaited<ReturnType<typeof caseDomainFixture>>
beforeAll(async()=>{f=await caseDomainFixture(process.env.UE_CASE_DOMAIN_NATIVE==='1');await f.db.exec(compileHandoffPacketJsonSql())},60000)
afterAll(async()=>{await f?.db.close()})
const compact=async(value:unknown)=>(await f.db.query<{value:string}>('SELECT public.ue_handoff_packet_compact_json_v1($1::jsonb) value',[JSON.stringify(value)])).rows[0].value
it('preserves fractional, exponent, tie, boundary, subnormal and signed-zero values using JavaScript as the independent oracle',async()=>{
 const vectors=[0,-0,1,-1,1.5,-1234.56789,0.1+0.2,1e-7,1e-6,1e20,1e21,1e23,1000000000000000100,
  Number.MAX_VALUE,Number.MIN_VALUE,2.2250738585072014e-308,9007199254740991,9007199254740992,1.2345678901234567]
 // Deterministic binary samples cover all exponent ranges and signs, beyond decimal literals.
 let bits=0x719ab32dc48e650fn
 while(vectors.length<531){bits^=bits<<13n;bits^=bits>>7n;bits^=bits<<17n;bits=BigInt.asUintN(64,bits);const buffer=Buffer.alloc(8);buffer.writeBigUInt64BE(bits);const value=buffer.readDoubleBE();if(Number.isFinite(value))vectors.push(value)}
 const rows=(await f.db.query<{ordinal:number;encoded:string}>('SELECT ordinal::integer ordinal,public.ue_handoff_packet_compact_json_v1(value) encoded FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY source(value,ordinal) ORDER BY ordinal',[JSON.stringify(vectors)])).rows
 expect(rows).toHaveLength(vectors.length)
 expect(rows.map(row=>row.encoded)).toEqual(vectors.map(value=>JSON.stringify(value)))
})
it('preserves nested packet payload hashes and UTF16 key order without depending on caller float display settings',async()=>{
 const payload={'😀':{ratio:1.5,tiny:1e-7},'\ue000':[{value:1e21},Number.MIN_VALUE],plain:'é 日本語'}
 await f.db.exec('BEGIN;SET LOCAL extra_float_digits=-15')
 try{const value=await compact(payload);expect(JSON.parse(value)).toEqual(payload);expect((await f.db.query<{value:string}>('SELECT encode(sha256(convert_to(public.ue_handoff_packet_compact_json_v1($1::jsonb),\'UTF8\')),\'hex\') value',[JSON.stringify(payload)])).rows[0].value).toBe(sha256Of(payload))}
 finally{await f.db.exec('ROLLBACK')}
})
it('admits only the three exact immutable invoker functions and non-grantable private-reader execution',async()=>{
 const rows=(await f.db.query(HANDOFF_PACKET_JSON_CATALOG_QUERY)).rows
 expect(rows).toHaveLength(3);expect(await handoffPacketJsonViolations(rows)).toEqual([])
 for(const row of rows){expect(row.owner).toBe('ue_v2_owner');expect(row.definer).toBe(false);expect(row.volatility).toBe('i');expect((row.executeAcl as {role:string;grantable:boolean}[]).map(g=>g.role).sort()).toEqual(['nzila_auth_org_authority_reader','ue_v2_owner']);expect((row.executeAcl as {grantable:boolean}[]).every(g=>!g.grantable)).toBe(true)}
 for(const delta of [{body:'RETURN true;'},{owner:'union_eyes_runtime'},{definer:true},{volatility:'v'},{config:['search_path=public']},{executeAcl:[{role:'PUBLIC',grantable:false}]},{strict:true},{parallel:'s'},{cost:1},{defaultCount:1},{support:'rogue.support'}])
  expect(await handoffPacketJsonViolations([{...rows[0],...delta},...rows.slice(1)])).not.toEqual([])
 for(const invalid of [rows.slice(1),[...rows,rows[0]],[rows[0],rows[0],rows[2]]])expect(await handoffPacketJsonViolations(invalid)).not.toEqual([])
 expect(HANDOFF_PACKET_JSON_FUNCTIONS.map(spec=>spec.name)).toEqual(['ue_handoff_packet_number_v1','ue_handoff_packet_json_key_v1','ue_handoff_packet_compact_json_v1'])
})
