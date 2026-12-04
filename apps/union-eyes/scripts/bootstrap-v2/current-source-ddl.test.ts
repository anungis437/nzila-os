/** Current source DDL must have one producer for each physical index identity. */
import {readFileSync} from 'node:fs'
import {describe,expect,it} from 'vitest'
import {folder,type V2Plan} from './source'
import path from 'node:path'

describe('current model DDL producer identities',()=>{
 it('emits each schema/index identity once, including the conditional respondent constraint',()=>{
  const plan=JSON.parse(readFileSync(path.join(folder,'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),'utf8')) as V2Plan
  const indexes=new Map<string,string[]>()
  for(const statement of plan.statements){
    const match=/^CREATE\s+(?:UNIQUE\s+)?INDEX\s+("[^".]+"(?:\."[^".]+")?)\s+ON\s+(?:"([^".]+)"\.)?"([^".]+)"/i.exec(statement.sql)
    if(!match)continue
    const identity=(match[2]??'public')+'.'+match[1]
    indexes.set(identity,[...(indexes.get(identity)??[]),statement.canonicalId])
  }
  expect(indexes.size).toBeGreaterThan(100)
  expect([...indexes].filter(([,producers])=>producers.length!==1)).toEqual([])
  expect(indexes.get('public."case_respondent_active_uniq"')).toHaveLength(1)
 })
})

import { assertNoDuplicateNamedConstraints } from './declared-constraint-identities'

describe('whole named table-constraint producer coherence',()=>{
 it('reports duplicate PK/FK/UNIQUE/CHECK producers together, including added-column syntax',async()=>{
  const sql=[`CREATE TABLE public.example(id int CONSTRAINT pk PRIMARY KEY, parent int,
    CONSTRAINT uq UNIQUE(id,parent),CONSTRAINT fk FOREIGN KEY(parent) REFERENCES public.example(id),CONSTRAINT ck CHECK(id>0));`,
    'ALTER TABLE public.example ADD CONSTRAINT pk PRIMARY KEY(id);',
    'ALTER TABLE public.example ADD CONSTRAINT uq UNIQUE(id,parent);',
    'ALTER TABLE public.example ADD CONSTRAINT fk FOREIGN KEY(parent) REFERENCES public.example(id);',
    'ALTER TABLE public.example ADD COLUMN extra int CONSTRAINT ck CHECK(extra>0);']
  let caught:unknown
  try{await assertNoDuplicateNamedConstraints(sql)}catch(error){caught=error}
  const prefix='UE_V2_DUPLICATE_NAMED_CONSTRAINT_PRODUCERS:'
  expect(caught).toBeInstanceOf(Error)
  const duplicates=JSON.parse((caught as Error).message.slice(prefix.length))
  expect(duplicates.map((entry:{identity:string[]})=>entry.identity[2]).sort()).toEqual(['ck','fk','pk','uq'])
  expect(duplicates.every((entry:{producers:unknown[]})=>entry.producers.length===2)).toBe(true)
 })
 it('keeps distinct table/schema constraint identities separate and permits unnamed source constraints',async()=>{
  await expect(assertNoDuplicateNamedConstraints(['CREATE TABLE public.a(id int CONSTRAINT pk PRIMARY KEY);','CREATE TABLE public.b(id int CONSTRAINT pk PRIMARY KEY);','CREATE TABLE other.a(id int CONSTRAINT pk PRIMARY KEY);','ALTER TABLE public.a ADD CHECK(id>0);'])).resolves.toBeUndefined()
 })
 it('requires one producer for every named constraint in the actual current source plan',async()=>{
  const plan=JSON.parse(readFileSync(path.join(folder,'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),'utf8')) as V2Plan
  await expect(assertNoDuplicateNamedConstraints(plan.statements.map(statement=>statement.sql))).resolves.toBeUndefined()
 })
})
