/** Source-only complete constructor structure. This is no substitute for the
 * genuine restricted installer, actual current authority or native execution. */
import {it,expect} from 'vitest'
import {compileExternalPacketCurrentProgramSql,EXTERNAL_PACKET_CURRENT_FUNCTIONS,EXTERNAL_PACKET_CURRENT_ATTACHMENTS} from '../external-packet-current-program'
import {externalPacketSourceColumns,EXTERNAL_PACKET_SOURCE_TABLES,EXTERNAL_PACKET_RESPONDENT_COLUMNS} from '../external-packet-source-policies'
// Deliberately controlled SOURCE DDL. The complete real plan and source-created
// native catalogue remain a separate central-adoption gate, never this fixture.
const physicalProgrammes=[...EXTERNAL_PACKET_SOURCE_TABLES.map(t=>`CREATE TABLE public.${t}(id uuid,source_only_column text
 ${t==='document_intakes'?',operation text,target_document_id uuid,accepted_document_id uuid,accepted_version_id uuid':''}
 ${t==='case_respondents'?',organization_id uuid,recorded_at timestamptz,respondent_user_id text,revoked_at timestamptz,revoked_by text,revoked_proposal_id uuid,scope_id uuid':''}
 ${t==='organization_members'?',deleted_at timestamp with time zone,name text,organization_id uuid,user_id text':''});`),
 'ALTER TABLE public.case_authority_scopes ADD COLUMN hidden_parent_source text;']
it('derives the complete ordered CREATE/ALTER source-column union and emits no runtime table grants or target fallback',async()=>{
 const columns=await externalPacketSourceColumns(physicalProgrammes),sql=await compileExternalPacketCurrentProgramSql({physicalProgrammes})
 expect(columns.length).toBeGreaterThan(25)
 expect(columns.find(x=>x.table==='document_intakes')?.select).toEqual(expect.arrayContaining(['operation','target_document_id','accepted_document_id','accepted_version_id']))
 expect(columns.find(x=>x.table==='case_authority_scopes')?.select).toContain('hidden_parent_source')
 expect(sql).toContain('"hidden_parent_source"')
 // The directory is a purpose projection rather than a snapshot source. Its
 // four real declared fields are mandatory; fixture-only extras stay private.
 expect(columns.find(x=>x.table==='organization_members')?.select).toEqual(['deleted_at','name','organization_id','user_id'])
 expect(sql).toContain('GRANT SELECT("deleted_at","name","organization_id","user_id") ON public."organization_members"')
 expect(columns.find(x=>x.table==='case_respondents')?.select).toEqual(EXTERNAL_PACKET_RESPONDENT_COLUMNS)
 expect(sql).toContain('GRANT SELECT("organization_id","recorded_at","respondent_user_id","revoked_at","revoked_by","revoked_proposal_id","scope_id") ON public."case_respondents"')
 for(const column of EXTERNAL_PACKET_RESPONDENT_COLUMNS){
  const absent=physicalProgrammes.map(programme=>programme.startsWith('CREATE TABLE public.case_respondents(')?programme.replace(new RegExp(','+column+' (?:timestamptz|uuid|text)'), ''):programme)
  await expect(externalPacketSourceColumns(absent)).rejects.toThrow('respondent source column is absent')
 }
 for(const column of ['deleted_at timestamp with time zone','name text','organization_id uuid','user_id text']){
  const absent=physicalProgrammes.map(programme=>programme.startsWith('CREATE TABLE public.organization_members(')?programme.replace(','+column,''):programme)
  await expect(externalPacketSourceColumns(absent)).rejects.toThrow('External packet directory source column is absent')
 }

 await expect(externalPacketSourceColumns([])).rejects.toThrow('required')
 await expect(externalPacketSourceColumns(physicalProgrammes.slice(1))).rejects.toThrow('absent')
 await expect(externalPacketSourceColumns([...physicalProgrammes,physicalProgrammes[0]])).rejects.toThrow('Duplicate source table producer')
 expect(sql).not.toMatch(/GRANT (?:SELECT|INSERT|UPDATE|DELETE)[\s\S]{0,50}TO union_eyes_(?:runtime|system)/)
 expect(sql).not.toMatch(/CREATE ROLE|ALTER ROLE|GRANT CREATE|INSERT INTO.*__drizzle|DISABLE ROW LEVEL|BYPASSRLS/)
})
it('creates and attaches every private function while installer owns it, sets exact ACLs before transfer and never grants installer EXECUTE',async()=>{
 const sql=await compileExternalPacketCurrentProgramSql({physicalProgrammes})
 const firstTransfer=sql.indexOf('ALTER FUNCTION '),lastCreate=sql.lastIndexOf('CREATE FUNCTION ')
 expect(firstTransfer).toBeGreaterThan(lastCreate)
 for(const attachment of EXTERNAL_PACKET_CURRENT_ATTACHMENTS){
  expect(sql.indexOf('TRIGGER '+attachment.name+' ')).toBeGreaterThan(lastCreate)
  expect(sql.indexOf('TRIGGER '+attachment.name+' ')).toBeLessThan(firstTransfer)
 }
 expect(sql.indexOf('REVOKE ALL ON FUNCTION ')).toBeLessThan(firstTransfer)
 expect(sql.slice(firstTransfer)).not.toMatch(/GRANT EXECUTE|REVOKE ALL ON FUNCTION|CREATE POLICY|CREATE TRIGGER/)
 expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION[^;]* TO ue_v2_owner/)
 expect(new Set(EXTERNAL_PACKET_CURRENT_FUNCTIONS.map(f=>f.schema+'.'+f.name)).size).toBe(EXTERNAL_PACKET_CURRENT_FUNCTIONS.length)
})
