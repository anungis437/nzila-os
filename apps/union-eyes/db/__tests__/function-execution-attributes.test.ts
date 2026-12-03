import {expect,it} from 'vitest'
import {projectFunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
const scalar=`CREATE FUNCTION public.header_probe(target uuid DEFAULT NULL) RETURNS boolean LANGUAGE sql SET search_path=pg_catalog,public AS $$SELECT true$$;`
it('projects complete default execution attributes from the source function',async()=>{
 expect(await projectFunctionExecutionAttributes([scalar])).toEqual([{signature:'public.header_probe(uuid)',functionKind:'f',parallel:'u',cost:100,rows:0,variadic:null,support:null}])
})
it('projects explicit SAFE/RESTRICTED, fractional cost and set-returning rows without target learning',async()=>{
 const safe=scalar.replace('LANGUAGE sql','LANGUAGE sql PARALLEL SAFE COST 42.5')
 expect((await projectFunctionExecutionAttributes([safe]))[0]).toMatchObject({parallel:'s',cost:42.5,rows:0})
 const set=`CREATE FUNCTION public.set_probe() RETURNS SETOF integer LANGUAGE sql PARALLEL RESTRICTED COST 7 ROWS 5 SET search_path=pg_catalog,public AS $$SELECT 1$$;`
 expect((await projectFunctionExecutionAttributes([set]))[0]).toMatchObject({signature:'public.set_probe()',parallel:'r',cost:7,rows:5})
})
it('uses the same supported type aliases as the full source function descriptor',async()=>{
 const source=`CREATE FUNCTION public.type_probe(x float4,y float8,z bpchar,t timestamp) RETURNS integer LANGUAGE sql SET search_path=pg_catalog,public AS $$SELECT 1$$;`
 expect((await projectFunctionExecutionAttributes([source]))[0].signature).toBe('public.type_probe(real,double precision,character,timestamp without time zone)')
})
it('fails closed for unreviewed variadic/support/header-alter producers',async()=>{
 for(const source of [scalar.replace('target uuid DEFAULT NULL','VARIADIC target uuid[]'),scalar.replace('LANGUAGE sql','LANGUAGE sql SUPPORT public.unreviewed_support')])
  await expect(projectFunctionExecutionAttributes([source])).rejects.toThrow()
 await expect(projectFunctionExecutionAttributes([scalar,'ALTER FUNCTION public.header_probe(uuid) PARALLEL SAFE'])).rejects.toThrow('SOURCE_EXECUTION_ALTER_HEADER_REVIEW_REQUIRED')
})
it('keeps fresh additive-only refusal while explicitly forwarding the existing immutable-reference mode',async()=>{
 const replacement=scalar.replace('CREATE FUNCTION public.','CREATE OR REPLACE FUNCTION ').replace('LANGUAGE sql','LANGUAGE sql PARALLEL SAFE COST 9')
 await expect(projectFunctionExecutionAttributes([scalar,replacement])).rejects.toThrow()
 expect(await projectFunctionExecutionAttributes([scalar,replacement],{immutableReferenceOnly:true})).toEqual([
  {signature:'public.header_probe(uuid)',functionKind:'f',parallel:'s',cost:9,rows:0,variadic:null,support:null},
 ])
})
