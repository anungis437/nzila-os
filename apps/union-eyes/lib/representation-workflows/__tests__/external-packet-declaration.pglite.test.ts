import {declaredConditionalIndexMatches} from '../../../scripts/bootstrap-v2/manifest'
/** Declaration geometry only. No reader, canonical session or product authority is installed. */
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {PgDialect} from 'drizzle-orm/pg-core'
import {getTableConfig} from 'drizzle-orm/pg-core'
import {it,expect} from 'vitest'
import {externalPacketRequests,externalPacketEvents} from '@/db/schema/external-packet-schema'
const declaration=readFileSync(new URL('../../../db/migrations-platform/0114_external_packet_purpose.sql',import.meta.url),'utf8')
it('constructs only two declaration stores with exact checks/FKs/indexes and no runtime/system raw grants',async()=>{
 const db=new PGlite();try{
  await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
   CREATE TABLE public.organizations(id uuid PRIMARY KEY);
   CREATE TABLE public.grievances(id uuid PRIMARY KEY,organization_id uuid NOT NULL,UNIQUE(organization_id,id));
   CREATE TABLE public.grievance_handoff_packets(id uuid PRIMARY KEY,organization_id uuid NOT NULL);
   CREATE TABLE public.grievance_representation_records(id uuid PRIMARY KEY,organization_id uuid NOT NULL);`)
  await db.exec(declaration)
  for(const table of[externalPacketRequests,externalPacketEvents]){
   const config=getTableConfig(table),columns=(await db.query<{name:string;type:string;required:boolean}>(`SELECT a.attname name,
    format_type(a.atttypid,a.atttypmod) type,a.attnotnull required FROM pg_attribute a
    WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,['public.'+config.name])).rows
   expect(columns.map(c=>c.name)).toEqual(config.columns.map(c=>c.name))
   expect(columns.every(c=>c.required)).toBe(true)
   const constraints=(await db.query<{name:string;kind:string}>(`SELECT conname name,contype::text kind FROM pg_constraint WHERE conrelid=$1::regclass`,['public.'+config.name])).rows
   expect(constraints.filter(c=>c.kind==='c').map(c=>c.name).sort()).toEqual(config.checks.map(c=>c.name).sort())
   expect(constraints.filter(c=>c.kind==='f')).toHaveLength(config.foreignKeys.length)
   const indexes=(await db.query<{name:string}>(`SELECT indexname name FROM pg_indexes WHERE schemaname='public' AND tablename=$1`,[config.name])).rows
   expect(indexes.map(i=>i.name).filter(n=>!n.endsWith('_pkey')).sort()).toEqual(config.indexes.map(i=>i.config.name).sort())
   for(const role of['union_eyes_runtime','union_eyes_system'])for(const privilege of['SELECT','INSERT','UPDATE','DELETE'])
    expect((await db.query<{allowed:boolean}>('SELECT has_table_privilege($1,$2,$3) allowed',[role,'public.'+config.name,privilege])).rows[0].allowed).toBe(false)
  }
  expect(declaration).not.toMatch(/CREATE (?:OR REPLACE )?FUNCTION|CREATE ROLE ue_external_packet_reader|CREATE POLICY/)
  expect((await db.query<{exists:boolean}>("SELECT EXISTS(SELECT FROM pg_roles WHERE rolname='ue_external_packet_reader') exists")).rows[0].exists).toBe(false)
 }finally{await db.close()}
})
it('refuses malformed binding and cross-tenant parent references; approval receipts are repeated only with different real operation IDs',async()=>{
 const db=new PGlite();try{
  await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
   CREATE TABLE organizations(id uuid PRIMARY KEY);CREATE TABLE grievances(id uuid PRIMARY KEY,organization_id uuid NOT NULL,UNIQUE(organization_id,id));
   CREATE TABLE grievance_handoff_packets(id uuid PRIMARY KEY,organization_id uuid NOT NULL);CREATE TABLE grievance_representation_records(id uuid PRIMARY KEY,organization_id uuid NOT NULL);`)
  await db.exec(declaration)
  await db.exec('DROP INDEX public.ue_external_packet_event_once;'+currentEventIndexSql())
  const [org,foreign,caseId,packet,attestation,id]=Array.from({length:6},()=>randomUUID())
  await db.query('INSERT INTO organizations VALUES($1::uuid),($2::uuid)',[org,foreign]);await db.query('INSERT INTO grievances VALUES($1::uuid,$2::uuid)',[caseId,org])
  await db.query('INSERT INTO grievance_handoff_packets VALUES($1::uuid,$2::uuid)',[packet,org]);await db.query('INSERT INTO grievance_representation_records VALUES($1::uuid,$2::uuid)',[attestation,org])
  const binding={version:'ue-external-packet-binding/1',purpose:'national_lro_handoff',requestId:id,organizationId:org,caseKind:'grievance',caseId,
   packetId:packet,attestationRecordId:attestation,representativeOrganizationId:foreign,representativeUserId:'external:text',representedMemberUserId:'member:text',issuerUserId:'issuer:text'}
  const insert=`INSERT INTO ue_external_packet_requests VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::uuid,
   'external:text','member:text','issuer:text',$7::uuid,$8::jsonb,$9,clock_timestamp(),clock_timestamp()+interval '1 hour')`
  const args=[id,org,caseId,packet,attestation,foreign,randomUUID(),JSON.stringify(binding),'a'.repeat(64)]
  await expect(db.query(insert,[...args.slice(0,7),'{}',args[8]])).rejects.toMatchObject({code:'23514'})
  await expect(db.query(insert,[id,foreign,caseId,packet,attestation,org,randomUUID(),JSON.stringify({...binding,organizationId:foreign,representativeOrganizationId:org}),'a'.repeat(64)])).rejects.toMatchObject({code:'23503'})
  await db.query(insert,args)
  const vote=`INSERT INTO ue_external_packet_events VALUES($1::uuid,$2::uuid,$3::uuid,'approval_cast',$4::uuid,'approver:text',clock_timestamp(),'{}'::jsonb)`
  const operation=randomUUID();await db.query(vote,[randomUUID(),org,id,operation]);await db.query(vote,[randomUUID(),org,id,randomUUID()])
  await expect(db.query(vote,[randomUUID(),org,id,operation])).rejects.toMatchObject({code:'23505'})
  const event=`INSERT INTO ue_external_packet_events VALUES($1::uuid,$2::uuid,$3::uuid,$4::text,$5::uuid,'approver:text',clock_timestamp(),'{}'::jsonb)`
  for(const kind of['member_consented','grant_issued','member_withdrew','grant_revoked','recipient_acknowledged']){
   await db.query(event,[randomUUID(),org,id,kind,randomUUID()])
   await expect(db.query(event,[randomUUID(),org,id,kind,randomUUID()])).rejects.toMatchObject({code:'23505'})
  }
  for(let n=0;n<2;n++)await db.query(event,[randomUUID(),org,id,'archive_released',randomUUID()])
  await expect(db.query(event,[randomUUID(),org,id,'unknown_event',randomUUID()])).rejects.toMatchObject({code:'23514'})
  await expect(db.query(event,[randomUUID(),org,id,null,randomUUID()])).rejects.toMatchObject({code:'23502'})

 }finally{await db.close()}
})

const boundsDialect=new PgDialect()
const principalBoundsName='ue_external_packet_request_principals'
const actorBoundsName='ue_external_packet_event_actor'
function currentBounds(name:string){
 const table=name===principalBoundsName?externalPacketRequests:externalPacketEvents
 const check=getTableConfig(table).checks.find(check=>check.name===name)
 if(!check)throw Error('Exact current bounds source is required')
 return boundsDialect.sqlToQuery(check.value).sql
}
async function historicalBoundsFixture(){
 const db=new PGlite()
 try{
  await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
   CREATE TABLE public.organizations(id uuid PRIMARY KEY);
   CREATE TABLE public.grievances(id uuid PRIMARY KEY,organization_id uuid NOT NULL,UNIQUE(organization_id,id));
   CREATE TABLE public.grievance_handoff_packets(id uuid PRIMARY KEY,organization_id uuid NOT NULL);
   CREATE TABLE public.grievance_representation_records(id uuid PRIMARY KEY,organization_id uuid NOT NULL);`)
  await db.exec(declaration)
  const rows=(await db.query<{name:string;expression:string}>(`SELECT conname AS name,pg_get_expr(conbin,conrelid,false) AS expression FROM pg_constraint WHERE conname IN('${principalBoundsName}','${actorBoundsName}') ORDER BY conname`)).rows
  expect(rows).toHaveLength(2)
  return {db,old:new Map(rows.map(row=>[row.name,row.expression]))}
 }catch(error){await db.close();throw error}
}
it('preserves true false and NULL principal/actor truth values for explicit source bounds at every boundary',async()=>{
 const {db,old}=await historicalBoundsFixture()
 try{
  const principal=currentBounds(principalBoundsName),actor=currentBounds(actorBoundsName)
  expect(principal).not.toMatch(/\bBETWEEN\b/);expect(actor).not.toMatch(/\bBETWEEN\b/)
  const principals:Array<[string|null,string|null,string|null,boolean|null]>=[
   ['r','m','i',true],['é','文','i',true],['r'.repeat(255),'m'.repeat(255),'i'.repeat(255),true],
   ...[0,1,2].flatMap(index=>[0,256].map(length=>{const values=['r','m','i'];values[index]=values[index].repeat(length);return [...values,false] as [string,string,string,boolean]})),
   [' r ','m','i',false],['r',' m ','i',false],['r','m',' i ',false],['r','r','i',false],['r','m','r',false],['r','m','m',false],
   [null,'m','i',null],['r',null,'i',null],['r','m',null,null],
  ]
  for(const [representative,member,issuer,expected]of principals){
   const row=(await db.query<{old:boolean|null;current:boolean|null}>(`SELECT (${old.get(principalBoundsName)}) AS old,(${principal}) AS current FROM(SELECT $1::text AS representative_user_id,$2::text AS represented_member_user_id,$3::text AS issuer_user_id) input`,[representative,member,issuer])).rows[0]
   expect(row).toEqual({old:expected,current:expected})
  }
  const actors:Array<[string|null,string|null,boolean|null]>=[['x','2026-11-30T12:00:00Z',true],['x'.repeat(255),'2026-11-30T12:00:00Z',true],['','2026-11-30T12:00:00Z',false],['x'.repeat(256),'2026-11-30T12:00:00Z',false],[' x ','2026-11-30T12:00:00Z',true],['x','infinity',false],['x','-infinity',false],[null,'2026-11-30T12:00:00Z',null],['x',null,null],[null,null,null]]
  for(const [recordedBy,recordedAt,expected]of actors){
   const row=(await db.query<{old:boolean|null;current:boolean|null}>(`SELECT (${old.get(actorBoundsName)}) AS old,(${actor}) AS current FROM(SELECT $1::text AS recorded_by,$2::timestamptz AS recorded_at) input`,[recordedBy,recordedAt])).rows[0]
   expect(row).toEqual({old:expected,current:expected})
  }
 }finally{await db.close()}
})
it('keeps current source CHECK deparse bytes exact through three reparses without changing any other clauses',async()=>{
 const db=new PGlite()
 try{
  await db.exec('BEGIN')
  for(const [family,name,columns]of[['principals',principalBoundsName,'representative_user_id text,represented_member_user_id text,issuer_user_id text'],['actor',actorBoundsName,'recorded_by text,recorded_at timestamptz']]as const){
   let expression=currentBounds(name),initial:string|undefined
   for(let cycle=0;cycle<=3;cycle++){
    const table='ue_packet_bounds_'+family+'_'+cycle
    await db.exec(`CREATE TEMP TABLE ${table}(${columns},CONSTRAINT bounds CHECK(${expression})) ON COMMIT DROP`)
    const rows=(await db.query<{expression:string}>(`SELECT pg_get_expr(conbin,conrelid,false) AS expression FROM pg_constraint WHERE conrelid=$1::regclass AND conname='bounds'`,['pg_temp.'+table])).rows
    expect(rows).toHaveLength(1);expression=rows[0].expression
    if(initial===undefined)initial=expression
    else expect(expression).toBe(initial)
   }
  }
  await db.exec('ROLLBACK')
 }finally{await db.close()}
})

function currentEventIndexPredicate(){
 const index=getTableConfig(externalPacketEvents).indexes.find(index=>index.config.name==='ue_external_packet_event_once')
 if(!index?.config.where)throw Error('Exact declared once-event index predicate required')
 expect(index.config.unique).toBe(true)
 expect(index.config.columns.map(column=>'name' in column?column.name:null)).toEqual(['organization_id','request_id','event_kind'])
 return boundsDialect.sqlToQuery(index.config.where).sql
}
function currentEventIndexSql(){
 return `CREATE UNIQUE INDEX ue_external_packet_event_once ON public.ue_external_packet_events(organization_id,request_id,event_kind) WHERE ${currentEventIndexPredicate()};`
}
it('preserves every once-event IN truth value including unknown empty and NULL kinds with explicit typed ANY',async()=>{
 const line=declaration.split('\n').filter(line=>line.startsWith('CREATE UNIQUE INDEX ue_external_packet_event_once '))
 expect(line).toHaveLength(1)
 const old=line[0].slice(line[0].indexOf(' WHERE ')+7).replace(/;$/,'')
 const current=currentEventIndexPredicate();expect(current).toContain('ANY(ARRAY[');expect(current).not.toMatch(/\bIN\(/)
 const db=new PGlite()
 try{
  for(const kind of['member_consented','grant_issued','member_withdrew','grant_revoked','recipient_acknowledged','approval_cast','archive_released','unknown_event','','member_consented ',null]){
   const expected=kind===null?null:['member_consented','grant_issued','member_withdrew','grant_revoked','recipient_acknowledged'].includes(kind)
   expect((await db.query<{old:boolean|null;current:boolean|null}>(`SELECT (${old}) AS old,(${current}) AS current FROM(SELECT $1::text AS event_kind) input`,[kind])).rows).toEqual([{old:expected,current:expected}])
  }
 }finally{await db.close()}
})
it('keeps exact typed once-event index source equal to PostgreSQL deparse across three reparses and rejects semantic drift',async()=>{
 const db=new PGlite(),source=currentEventIndexSql()
 const identity={table:'ue_external_packet_events',name:'ue_external_packet_event_once',columns:['organization_id','request_id','event_kind']}
 try{
  await db.exec('BEGIN;CREATE TABLE public.ue_external_packet_events(organization_id uuid,request_id uuid,event_kind text);')
  let statement=source,first:string|undefined
  for(let cycle=0;cycle<=3;cycle++){
   await db.exec(statement)
   const rows=(await db.query<{definition:string}>("SELECT pg_get_indexdef('public.ue_external_packet_event_once'::regclass) AS definition")).rows
   expect(rows).toHaveLength(1);const definition=rows[0].definition
   expect(await declaredConditionalIndexMatches(source,definition,identity)).toBe(true)
   if(first===undefined)first=definition
   else expect(definition).toBe(first)
   for(const changed of[definition.replace("'member_consented'::text","'approval_cast'::text"),definition.replace('organization_id, request_id','request_id, organization_id'),definition.replace('CREATE UNIQUE INDEX','CREATE INDEX'),definition.replace(' WHERE ',' INCLUDE (event_kind) WHERE ')])
    expect(await declaredConditionalIndexMatches(source,changed,identity)).toBe(false)
   await db.exec('DROP INDEX public.ue_external_packet_event_once;');statement=definition
  }
  await db.exec('ROLLBACK')
 }finally{await db.close()}
})
