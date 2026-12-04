/** Installer metadata only. Request GUCs confer no application authority through this utility. */
export interface InstallerOwnerContext {
 databaseOwner:string;schemaOwner:string;ownerPublicCreate:boolean
 acl:Array<{role:string;grantor:string;privilege:string;grantable:boolean}>
}
/** Canonical database ownership may confer CREATE implicitly through pg_database_owner. */
export const INSTALLER_OWNER_CONTEXT_QUERY=`SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
 ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public'`
export function preservingSchemaCreateHandoff(reader:string,namespace:string){
 if(!/^[a-z][a-z0-9_]{0,62}$/.test(reader)||!/^ue\.[a-z_]+\.install_topology$/.test(namespace))throw Error('Literal protected installer role/namespace required')
 return {
 prepare:`DO $owner_prepare$ DECLARE prior jsonb;BEGIN
 IF current_user<>'ue_v2_owner' AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Protected programme installer required';END IF;
 IF has_schema_privilege('${reader}','public','CREATE') THEN RAISE EXCEPTION 'Protected reader must initially have no CREATE';END IF;
 SELECT topology INTO prior FROM (${INSTALLER_OWNER_CONTEXT_QUERY}) source_topology;
 IF prior IS NULL THEN RAISE EXCEPTION 'Complete installer database/schema context required';END IF;
 PERFORM set_config('${namespace}',prior::text,true);
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'GRANT CREATE ON SCHEMA public TO ue_v2_owner';END IF;
 END $owner_prepare$;
 GRANT CREATE ON SCHEMA public TO ${reader};`,
 restore:`REVOKE CREATE ON SCHEMA public FROM ${reader};
 DO $owner_restore$ DECLARE prior jsonb:=NULLIF(current_setting('${namespace}',true),'')::jsonb;actual jsonb;BEGIN
 IF prior IS NULL THEN RAISE EXCEPTION 'Exact installer owner context preimage required';END IF;
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ue_v2_owner';END IF;
 SELECT topology INTO actual FROM (${INSTALLER_OWNER_CONTEXT_QUERY}) source_topology;
 IF actual IS DISTINCT FROM prior OR has_schema_privilege('${reader}','public','CREATE') THEN RAISE EXCEPTION 'Installer owner/schema/expanded ACL preservation or private CREATE revocation differs';END IF;
 PERFORM set_config('${namespace}','',true);
 END $owner_restore$;`,
 }
}
