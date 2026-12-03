/** SQL projection coherence only. Query authority and application journeys have separate native proofs. */
import { PGlite } from '@electric-sql/pglite'
import { PgDialect } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { expect,it } from 'vitest'
import { formalContinuationReadColumns,formalContinuationReadJoins } from './formal-continuation-read'
it('exposes actual formal state only for a coherent same-tenant governed mirror inside the selected claim scope',async()=>{
 const db=new PGlite();const org='41000000-0000-4000-8000-000000000001',other='42000000-0000-4000-8000-000000000001',id='43000000-0000-4000-8000-000000000001'
 try{
  await db.exec(`CREATE TABLE claims(claim_id uuid,organization_id uuid,resolution_outcome text,metadata jsonb);
   CREATE TABLE grievances(id uuid,organization_id uuid,status text,resolved_at timestamptz,closed_at timestamptz);
   CREATE TABLE case_authority_scopes(organization_id uuid,case_id uuid,claim_id uuid,grievance_id uuid,grievance_mirror_id uuid,mirror_recorded_at timestamptz)`)
  await db.query(`INSERT INTO claims VALUES($1,$2,'escalated_to_grievance',$3)`,[id,org,{escalatedGrievanceId:id,escalationKernelIdentity:id}])
  const read=async()=>{const q=new PgDialect().sqlToQuery(sql`SELECT ${formalContinuationReadColumns()} FROM claims c ${formalContinuationReadJoins()} WHERE c.organization_id=${org}::uuid AND c.claim_id=${id}::uuid`);return(await db.query(q.sql,q.params)).rows[0]}
  expect(await read()).toMatchObject({formalGrievanceId:null,formalGrievanceStatus:null})
  await db.query(`INSERT INTO grievances VALUES($1,$2,'filed',NULL,NULL)`,[id,org]);expect(await read()).toMatchObject({formalGrievanceId:null})
  await db.query(`INSERT INTO case_authority_scopes VALUES($1,$2,$2,NULL,$2,now())`,[other,id]);expect(await read()).toMatchObject({formalGrievanceId:null})
  await db.query('UPDATE case_authority_scopes SET organization_id=$1',[org]);expect(await read()).toMatchObject({formalGrievanceId:id,formalGrievanceStatus:'filed',formalResolvedAt:null})
  await db.query(`UPDATE grievances SET status='settled',resolved_at='2026-03-23T12:00:00Z'`);expect(await read()).toMatchObject({formalGrievanceId:id,formalGrievanceStatus:'settled'})
  await db.query(`UPDATE claims SET metadata='{}'`);expect(await read()).toMatchObject({formalGrievanceId:null,formalGrievanceStatus:null,formalResolvedAt:null})
 }finally{await db.close()}
},20000)
