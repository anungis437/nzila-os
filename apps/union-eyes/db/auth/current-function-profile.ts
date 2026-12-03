/** Literal source profile assertions for preserving/additive installer programmes. No target-derived expectations. */
import type {CurrentFunctionDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`
export function currentFunctionProfileSql(profiles:readonly CurrentFunctionDescriptor[],marker:string){
 if(!/^[a-z][a-z_]*$/.test(marker)||profiles.some(fn=>!['sql','plpgsql'].includes(fn.language)))throw Error('Literal reviewed function profile marker/language required')
 return `DO $${marker}$ DECLARE expected jsonb:=${literal(JSON.stringify(profiles))}::jsonb;item jsonb;f record;observed jsonb;acl jsonb;BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Current exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Current exact source function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Current exact source function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Current exact source function execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $${marker}$;`
}
