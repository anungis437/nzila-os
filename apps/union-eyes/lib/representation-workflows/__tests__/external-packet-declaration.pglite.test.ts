/** Declaration geometry only. No reader, canonical session or product authority is installed. */
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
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
 }finally{await db.close()}
})
