import type {PhysicalGuardContract} from './physical-guard-catalog'

/** Same explicit active local staff import contract as the existing membership import/review path.
 * A platform title or another organization's role supplies no eligibility. */
export const DIRECTORY_IDENTITY_STAFF_ROLES=['admin','president','vice_president','secretary_treasurer','chief_steward','officer','steward','executive','ceo','governance'] as const
export const DIRECTORY_IDENTITY_GUARD_BODY=`
DECLARE actor text:=nullif(current_setting('app.current_user_id',true),'');
BEGIN
 IF current_user='ue_v2_owner' OR EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
   THEN RAISE EXCEPTION 'DIRECTORY_PERSON_IDENTITY_IMMUTABLE' USING ERRCODE='42501'; END IF;
  -- Existing status/contact administration, including the bounded auth reactivation projection,
  -- keeps its existing RLS/column authority. A lifecycle fact is not account access.
  RETURN NEW;
 END IF;
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE
  OR NEW.user_id IS NULL OR length(NEW.user_id) NOT BETWEEN 1 AND 255 OR NEW.user_id<>btrim(NEW.user_id) OR NEW.user_id~'[[:cntrl:]]'
  OR NOT(actor=NEW.user_id OR EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[actor]) a
   WHERE a.user_id=actor AND a.organization_id=NEW.organization_id AND a.member_active AND a.user_active AND a.lifecycle_state='active'
    AND lower(a.role)=ANY(ARRAY[${DIRECTORY_IDENTITY_STAFF_ROLES.map(r=>`'${r}'`).join(',')}]::text[])))
  THEN RAISE EXCEPTION 'DIRECTORY_PERSON_CANONICAL_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 -- Business-only, pending, retired and disputed contact facts do not require or create portal membership.
 -- Exact-case identity and inbound admission independently recheck the current canonical link.
 -- DEFAULT and an explicitly supplied UUID are indistinguishable here. Always mint the runtime
 -- business ID; every caller must use RETURNING. Trusted owned seeders use their actual owner role.
 NEW.id:=gen_random_uuid();
 RETURN NEW;
END;
`
export const FORMAL_PERSON_IDENTITY_GUARDS:PhysicalGuardContract={
 source:'apps/union-eyes/db/auth/formal-person-identity-guards.ts',references:[],tables:['organization_members'],constraints:[],
 functions:[{name:'ue_guard_directory_person_identity',args:'',returns:'trigger',language:'plpgsql',volatility:'v',
  path:'pg_catalog',callable:false,body:DIRECTORY_IDENTITY_GUARD_BODY}],
 triggers:[{table_name:'organization_members',name:'ue_directory_person_identity',function_name:'ue_guard_directory_person_identity',tgtype:23,
  tgdeferrable:false,tginitdeferred:false,args_hex:'',
  definition:'CREATE TRIGGER ue_directory_person_identity BEFORE INSERT OR UPDATE ON public.organization_members FOR EACH ROW EXECUTE FUNCTION public.ue_guard_directory_person_identity()'}],
}
