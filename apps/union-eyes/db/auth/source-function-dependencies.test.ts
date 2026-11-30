/** Actual SQL parser source regressions. No target catalogue/expected runtime rows or function/table exemptions. */
import{describe,it,expect}from'vitest'
import{sourceFunctionBodyDependencies,sourceFunctionDependencyClosure}from'./source-function-dependencies'
import{projectCurrentCompilerSecurity}from'../../../../tooling/scripts/lib/union-eyes-current-security-contract'
const fixture=(body:string,more='')=>`CREATE FUNCTION public.ue_root() RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $body$${body}$body$;${more}`
const leaf=`CREATE FUNCTION public.ue_leaf() RETURNS boolean LANGUAGE sql SET search_path=pg_catalog,public AS $$SELECT true$$;`
async function closure(programme:string,physicalProgrammes=['CREATE TABLE public.ue_events(id boolean)']){const projected=await projectCurrentCompilerSecurity([programme]);return sourceFunctionDependencyClosure({functions:projected.functions,programmes:[programme],physicalProgrammes,roots:['public.ue_root']})}
describe('source SQL function dependency census',()=>{
 it('uses actual INSERT target and nested FuncCall nodes without confusing the table column list with a call',async()=>{
  const programme=fixture('BEGIN INSERT INTO public.ue_events(id) VALUES(public.ue_leaf()); END;',leaf)
  expect((await closure(programme)).map(fn=>fn.signature)).toEqual(['public.ue_leaf()','public.ue_root()'])
  const dependencies=await sourceFunctionBodyDependencies('BEGIN INSERT INTO public.ue_events(id) VALUES(public.ue_leaf()); END;','plpgsql')
  expect(dependencies.functions).toEqual([{schema:'public',name:'ue_leaf'}]);expect(dependencies.insertTargets).toEqual([{schema:'public',table:'ue_events',columns:['id']}])
 })
 it('retains genuine same-name calls even when a source table exists and refuses missing physical target/columns',async()=>{
  await expect(closure(fixture('BEGIN PERFORM public.ue_events(true); END;'))).rejects.toThrow('missing or overloaded: public.ue_events')
  for(const body of ['BEGIN INSERT INTO public.ue_missing(id) VALUES(true); END;','BEGIN INSERT INTO public.ue_events(unknown_column) VALUES(true); END;'])await expect(closure(fixture(body))).rejects.toThrow('physical source INSERT target/columns')
 })
 it('does not invent calls from comments or escaped/dollar string data, while preserving quoted and nested actual helper calls',async()=>{
  const source=String.raw`BEGIN /* public.ue_comment() /* auth_nested() */ */ RAISE NOTICE E'public.ue_not_called() \' auth_fake()'; PERFORM public."ue_leaf"(public.ue_nested()); RAISE NOTICE $message$public.ue_not_called_either()$message$; END;`
  expect((await sourceFunctionBodyDependencies(source,'plpgsql')).functions).toEqual([{schema:'public',name:'ue_leaf'},{schema:'public',name:'ue_nested'}])
 })
 it('recognizes actual CTE and relation alias column-list grammar without ignoring a same-name function used from FROM',async()=>{
  expect((await sourceFunctionBodyDependencies('BEGIN WITH ue_rows(id) AS (SELECT public.ue_leaf()) SELECT id FROM ue_rows; END;','plpgsql')).functions).toEqual([{schema:'public',name:'ue_leaf'}])
  expect((await sourceFunctionBodyDependencies('BEGIN SELECT * FROM public.ue_events AS ue_rows(id); END;','plpgsql')).functions).toEqual([])
  expect((await sourceFunctionBodyDependencies('BEGIN SELECT * FROM public.ue_events(true); END;','plpgsql')).functions).toEqual([{schema:'public',name:'ue_events'}])
 })
 it('parses genuine literal dynamic SQL and refuses unreviewed computed SQL rather than hiding helper references',async()=>{
  expect((await sourceFunctionBodyDependencies("BEGIN EXECUTE 'SELECT public.ue_leaf()'; END;",'plpgsql')).functions).toEqual([{schema:'public',name:'ue_leaf'}])
  for(const source of ["BEGIN EXECUTE query; END;","BEGIN EXECUTE 'SELECT public.ue_leaf()'||suffix; END;","BEGIN EXECUTE format('SELECT public.%I()',name); END;"])await expect(sourceFunctionBodyDependencies(source,'plpgsql')).rejects.toThrow('dynamic SQL')
 })
 it('keeps the complete transitive call closure and rejects overloads, unknown or foreign helper references',async()=>{
  const middle=`CREATE FUNCTION user_management.auth_middle() RETURNS boolean LANGUAGE sql SET search_path=pg_catalog,public AS $$SELECT public.ue_leaf()$$;`
  expect((await closure(fixture('BEGIN PERFORM user_management.auth_middle(); END;',middle+leaf))).map(fn=>fn.signature)).toEqual(['public.ue_leaf()','public.ue_root()','user_management.auth_middle()'])
  await expect(closure(fixture('BEGIN PERFORM user_management.auth_middle(); END;',middle))).rejects.toThrow('missing or overloaded: public.ue_leaf')
  await expect(closure(fixture('BEGIN PERFORM public.ue_leaf(); END;',leaf+`CREATE FUNCTION public.ue_leaf(value boolean) RETURNS boolean LANGUAGE sql SET search_path=pg_catalog,public AS $$SELECT value$$;`))).rejects.toThrow('overloaded: public.ue_leaf')
  await expect(closure(fixture('BEGIN PERFORM unexpected.ue_leaf(); END;',leaf))).rejects.toThrow('outside reviewed source namespaces')
 })
 it('retains every explicit qualified call without the helper prefix and refuses an unreviewed foreign namespace',async()=>{
  await expect(closure(fixture('BEGIN PERFORM public.other_helper(); END;'))).rejects.toThrow('missing or overloaded: public.other_helper')
  const foreign=`CREATE FUNCTION rogue.other_helper() RETURNS boolean LANGUAGE sql SET search_path=pg_catalog AS $$SELECT true$$;`
  await expect(closure(fixture('BEGIN PERFORM rogue.other_helper(); END;',foreign))).rejects.toThrow('outside reviewed source namespaces: rogue.other_helper')
  expect((await sourceFunctionBodyDependencies('SELECT rogue.other_helper()','sql')).functions).toEqual([{schema:'rogue',name:'other_helper'}])
  expect((await sourceFunctionBodyDependencies('BEGIN PERFORM pg_catalog.abs(-1); PERFORM length(\'value\'); END;','plpgsql')).functions).toEqual([])
  expect((await sourceFunctionBodyDependencies('BEGIN INSERT INTO public.other_table(id) VALUES(public.ue_leaf()); END;','plpgsql')).insertTargets).toEqual([{schema:'public',table:'other_table',columns:['id']}])
 })
 it('refuses unterminated or malformed executable source instead of returning an empty dependency set',async()=>{
  for(const source of ["BEGIN PERFORM public.ue_leaf(; END;","BEGIN /* unfinished",`BEGIN RAISE NOTICE 'unfinished`])await expect(sourceFunctionBodyDependencies(source,'plpgsql')).rejects.toThrow()
 })
})
