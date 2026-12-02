/** Real native counterexamples for the exact source-declared fixture role profile.
 * Only owned clone metadata is changed, always inside rolled-back transactions. */
import pg from 'pg'
import {readFileSync} from 'node:fs'
import {afterAll,beforeAll,describe,expect,it} from 'vitest'
import type {V2Plan} from '../../scripts/bootstrap-v2/source'
import {qualifyOwnedNativeApplicationPrivileges} from './native-application-privileges'
const URL=process.env.UE_NATIVE_OPERATOR_URL

describe.skipIf(!URL)('exact owned native application privilege profile',()=>{
 let client:pg.Client,plan:V2Plan
 const quote=(s:string)=>{if(!/^[a-zA-Z0-9_]{1,63}$/.test(s))throw Error('Owned role identifier required');return '"'+s+'"'}
 beforeAll(async()=>{
  plan=JSON.parse(readFileSync(new globalThis.URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
  client=new pg.Client({connectionString:URL});await client.connect()
 })
 afterAll(async()=>{await client?.query('ROLLBACK');await client?.end()})
 it('accepts only the exact declared graph and refuses every altered edge, login privilege and unrelated native failure',async()=>{
  const runtime=quote(decodeURIComponent(new globalThis.URL(process.env.UE_NATIVE_RUNTIME_URL!).username))
  const rogue=quote(decodeURIComponent(new globalThis.URL(URL!).pathname.slice(1))+'_rogue')
  const positive=await qualifyOwnedNativeApplicationPrivileges(client,plan)
  expect(positive.status).toBe('PASS_CURRENT_NATIVE_SOURCE_WITH_EXACT_DECLARED_APPLICATION_GRAPH')
  expect(positive.applicationRoleGraph.unknownEdgesAllowed).toBe(false)
  expect(positive.bareEngineProbe.mismatches).toEqual(['INSTALLER_FUNCTION_OWNER_DELEGATION_DRIFT'])
  const cases=[
   {name:'unknown member',sql:`CREATE ROLE ${rogue} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; GRANT union_eyes_runtime TO ${rogue}`,marker:'NATIVE_APPLICATION_ROLE_GRAPH_DRIFT'},
   {name:'admin option',sql:`GRANT union_eyes_runtime TO ${runtime} WITH ADMIN TRUE, INHERIT FALSE, SET TRUE`,marker:'NATIVE_APPLICATION_ROLE_GRAPH_DRIFT'},
   {name:'inherited role edge',sql:`GRANT union_eyes_runtime TO ${runtime} WITH ADMIN FALSE, INHERIT TRUE, SET TRUE`,marker:'NATIVE_APPLICATION_ROLE_GRAPH_DRIFT'},
   {name:'missing SET edge',sql:`GRANT union_eyes_runtime TO ${runtime} WITH ADMIN FALSE, INHERIT FALSE, SET FALSE`,marker:'NATIVE_APPLICATION_ROLE_GRAPH_DRIFT'},
   {name:'elevated credential',sql:`ALTER ROLE ${runtime} BYPASSRLS`,marker:'NATIVE_APPLICATION_ROLE_GRAPH_DRIFT'},
   {name:'other native failure',sql:'GRANT SELECT ON public.claims TO PUBLIC',marker:'NATIVE_CURRENT_SOURCE_PRIVILEGE_DRIFT'},
  ]
  for(const row of cases){
   await client.query('BEGIN')
   try{await client.query(row.sql);await expect(qualifyOwnedNativeApplicationPrivileges(client,plan),row.name).rejects.toThrow(row.marker)}
   finally{await client.query('ROLLBACK')}
   expect((await qualifyOwnedNativeApplicationPrivileges(client,plan)).mismatches,row.name+' restoration').toEqual([])
  }
 },180000)
})
