/** Fixed, zero-argument114 construction handoff. No request supplies SQL, target roles, principals or grants. */
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {parseSql} from '../lib/sql-census/parse'
import {clean} from './source-schema-shape'
import {getTableConfig} from 'drizzle-orm/pg-core'
import {externalPacketRequests,externalPacketEvents} from '../../db/schema/external-packet-schema'
import {compileAuthBootstrapSql} from './auth-sql'
import {compileAuthorityMembershipReaderSql} from '../../lib/authority/store/platform-identity'
import {compileExternalReadPrerequisiteGrantsSql} from '../../lib/external-resource-read/source'
import {registeredSecurityCompanions} from '../../db/auth/security-companions'
import {compileExternalPacketCurrentInstallationSql,externalPacketPhysicalColumnRequirements} from '../../db/auth/external-packet-companion'
import {EXTERNAL_PACKET_OWNER} from '../../lib/representation-workflows/external-packet-owner'
import {EXTERNAL_PACKET_CURRENT_FUNCTIONS} from '../../lib/representation-workflows/external-packet-current-program'
import {CASE_AUTHORITY_READER_ROLE} from '../../db/auth/case-authority-reader-schema'
import {EXTERNAL_PACKET_DIRECTORY_COLUMNS} from '../../lib/representation-workflows/external-packet-source-policies'
import {INSTALLER_OWNER_CONTEXT_QUERY,preservingSchemaCreateHandoff} from '../../db/auth/installer-owner-context'
import {projectCurrentCompilerSecurity,type CurrentFunctionDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {projectFunctionExecutionAttributes,type FunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
import {currentFunctionViolations,currentFunctionExecutionViolations} from '../../lib/operations/catalog-admission-core.mjs'
export const EXTERNAL_PACKET_INSTALLER_SCHEMA='ue_v2_packet_installer'
export const EXTERNAL_PACKET_INSTALLER_LOGIN='ue_v2_fixture_installer'
const owner='postgres',schema=EXTERNAL_PACKET_INSTALLER_SCHEMA,signature=(name:string)=>`${schema}.${name}()`
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`
const array=(values:readonly string[]|null)=>values===null?'NULL::text[]':`ARRAY[${values.map(literal).join(',')}]::text[]`
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const ownerWindow=preservingSchemaCreateHandoff(EXTERNAL_PACKET_OWNER,'ue.external_packet.install_topology')
function compilePacketUnusedRoleSql(options:{rolesPreprovisioned?:boolean}={}){
 return `${options.rolesPreprovisioned?'':`CREATE ROLE ${EXTERNAL_PACKET_OWNER} NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;`}
 DO $packet_prepare$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${EXTERNAL_PACKET_OWNER}' AND NOT(rolsuper OR rolinherit OR rolcreatedb OR rolcreaterole OR rolcanlogin OR rolbypassrls OR rolreplication))
  OR EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
  OR has_schema_privilege('${CASE_AUTHORITY_READER_ROLE}','public','CREATE')
  OR EXISTS(SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
  OR EXISTS(SELECT FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
  OR EXISTS(SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid=a.grantee WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
  OR EXISTS(SELECT FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a JOIN pg_roles r ON r.oid=a.grantee WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
  OR EXISTS(SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN pg_roles r ON r.oid=a.grantee WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
  OR EXISTS(SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a JOIN pg_roles r ON r.oid=a.grantee WHERE r.rolname='${EXTERNAL_PACKET_OWNER}' AND (n.nspname NOT IN('public','user_management') OR a.privilege_type<>'USAGE' OR a.is_grantable))
  THEN RAISE EXCEPTION 'EXTERNAL_PACKET_EXACT_UNUSED_OWNER_REQUIRED';END IF;
 END $packet_prepare$;`
}
export function compileExternalPacketRolePreparationSql(options:{rolesPreprovisioned?:boolean}={}){
 return `${compilePacketUnusedRoleSql(options)}
 GRANT USAGE ON SCHEMA public,user_management TO ${EXTERNAL_PACKET_OWNER};
 ${ownerWindow.prepare}
 GRANT CREATE ON SCHEMA public TO ${CASE_AUTHORITY_READER_ROLE};
 DO $packet_set$ BEGIN
 IF current_setting('server_version_num')::integer>=160000 THEN EXECUTE 'GRANT ${EXTERNAL_PACKET_OWNER} TO ue_v2_owner WITH ADMIN FALSE,INHERIT FALSE,SET TRUE';
 ELSE GRANT ${EXTERNAL_PACKET_OWNER} TO ue_v2_owner;END IF;
 END $packet_set$;`
}
export function compileExternalPacketRoleFinalizationSql(){return `
 REVOKE CREATE ON SCHEMA public FROM ${CASE_AUTHORITY_READER_ROLE};
 ${ownerWindow.restore}
 REVOKE ${EXTERNAL_PACKET_OWNER} FROM ue_v2_owner;
 DO $packet_final$ BEGIN
 IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
  OR has_schema_privilege('${EXTERNAL_PACKET_OWNER}','public','CREATE') OR has_schema_privilege('${CASE_AUTHORITY_READER_ROLE}','public','CREATE')
 THEN RAISE EXCEPTION 'EXTERNAL_PACKET_ROLE_LEASE_NOT_FINAL';END IF;
 END $packet_final$;`}
function matches(fn:CurrentFunctionDescriptor,header:FunctionExecutionAttributes){
 const acl=fn.executeAcl.map(grant=>grant.role+':'+grant.grantable).sort()
 return `EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
  WHERE p.oid=to_regprocedure(${literal(fn.signature)}) AND n.nspname=${literal(fn.schema)} AND p.proname=${literal(fn.name)}
  AND pg_get_userbyid(p.proowner)=${literal(fn.owner)} AND l.lanname=${literal(fn.language)}
  AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=${literal(fn.bodyDigest)}
  AND p.prokind=${literal(header.functionKind)} AND p.proparallel=${literal(header.parallel)} AND p.procost=${header.cost} AND p.prorows=${header.rows}
  AND p.provariadic=0 AND p.prosupport=0 AND p.provolatile=${literal(fn.volatility)} AND p.prosecdef=${fn.definer} AND p.proisstrict=${fn.strict} AND p.proleakproof=${fn.leakproof}
  AND format_type(p.prorettype,NULL)=${literal(fn.returns)} AND p.proretset=${fn.returnsSet} AND p.proargnames IS NOT DISTINCT FROM ${array(fn.argumentNames)}
  AND p.proargmodes::text[] IS NOT DISTINCT FROM ${array(fn.argumentModes)} AND ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(p.proallargtypes,p.proargtypes::oid[])) t)=${array(fn.allArgumentTypes)}
  AND p.pronargdefaults=${fn.defaultCount} AND pg_get_expr(p.proargdefaults,0) IS NOT DISTINCT FROM ${fn.defaults===null?'NULL::text':literal(fn.defaults)} AND p.proconfig IS NOT DISTINCT FROM ${array(fn.config)}
  AND ARRAY(SELECT COALESCE(r.rolname,'PUBLIC')||':'||a.is_grantable::text FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a LEFT JOIN pg_roles r ON r.oid=a.grantee WHERE a.privilege_type='EXECUTE' ORDER BY 1)=${array(acl)})`
}
/** Only the exact leading canonical role bookend may be removed for the trusted atomic constructor.
 * All remaining nodes are fixed source DDL. Transaction/session/role controls are refused. */
export async function externalPacketAtomicStatement(programme:string){
 const parsed=await parseSql(programme),bookend=await parseSql('SET LOCAL ROLE ue_v2_owner;')
 if(!parsed.ok||!bookend.ok||!isDeepStrictEqual(clean(parsed.statements[0]),clean(bookend.statements[0])))throw Error('Exact leading packet installer role node required')
 const allowed=new Set(['CreateFunctionStmt','AlterTableStmt','GrantStmt','CreatePolicyStmt','CreateTrigStmt','AlterOwnerStmt'])
 if(parsed.statements.slice(1).some(node=>Object.keys(node).length!==1||!allowed.has(Object.keys(node)[0])))throw Error('Packet atomic source contains unreviewed or session-control node')
 const prefix=/^\s*SET LOCAL ROLE ue_v2_owner;/
 if(!prefix.test(programme))throw Error('Exact leading packet installer role bytes required')
 return programme.replace(prefix,'')
}
/** Exact compiled source is pinned into one no-argument atomic trusted helper. There is no separately committable privilege lease. */
export async function compileExternalPacketInstallerBridge(databaseName:string){
 if(!/^[a-z_][a-z0-9_]{0,62}$/.test(databaseName))throw Error('External packet installer exact database binding required')
 const base=[compileAuthBootstrapSql({rolesPreprovisioned:true}),compileAuthorityMembershipReaderSql(),compileExternalReadPrerequisiteGrantsSql('auth'),
  ...registeredSecurityCompanions().filter(companion=>companion.id!=='external-packet').map(companion=>companion.compile()),compileExternalReadPrerequisiteGrantsSql('case-domain')]
 const programme=compileExternalPacketCurrentInstallationSql(),atomicProgramme=await externalPacketAtomicStatement(programme),before=(await projectCurrentCompilerSecurity(base)).functions,projection=await projectCurrentCompilerSecurity([...base,programme]),after=projection.functions
 const headers=await projectFunctionExecutionAttributes([...base,programme]),owned=(fn:CurrentFunctionDescriptor)=>[EXTERNAL_PACKET_OWNER,CASE_AUTHORITY_READER_ROLE].includes(fn.owner)
 const expectedBefore=before.filter(owned),expectedAfter=after.filter(owned)
 const check=(functions:readonly CurrentFunctionDescriptor[])=>functions.map(fn=>{const header=headers.find(item=>item.signature===fn.signature);if(!header||header.variadic!==null||header.support!==null)throw Error('Exact packet installer execution header required');return matches(fn,header)}).join(' AND ')
 const names=[...new Set(EXTERNAL_PACKET_CURRENT_FUNCTIONS.map(fn=>fn.name))]
 // Source geometry is independent of purpose-limited read grants. The existing
 // directory lookup remains its explicit four-column subset; every other table
 // (including case_respondents) must match its full declared physical columns.
 const columns=[...externalPacketPhysicalColumnRequirements().map(entry=>({table:entry.table,
  select:entry.table==='organization_members'?[...EXTERNAL_PACKET_DIRECTORY_COLUMNS]:entry.columns})),
  ...[externalPacketRequests,externalPacketEvents].map(table=>{const config=getTableConfig(table);return{table:config.name,select:config.columns.map(column=>column.name).sort()}})]
 const columnChecks=columns.map(entry=>`EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=${literal(entry.table)} AND c.relkind='r' AND pg_get_userbyid(c.relowner)='ue_v2_owner' AND c.relrowsecurity AND c.relforcerowsecurity
  AND ${entry.table==='organization_members'?array(entry.select)+' <@':'ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attname::text)='}${entry.table==='organization_members'?'ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)':array(entry.select)})`).join(' AND ')
 const context=`IF session_user<>'${EXTERNAL_PACKET_INSTALLER_LOGIN}' OR current_user<>'${owner}' OR current_database()<>${literal(databaseName)}
  OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT(rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))
  OR (SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=session_user)<>1
  OR NOT EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member JOIN pg_roles target ON target.oid=m.roleid
   WHERE member.rolname=session_user AND target.rolname='ue_v2_owner' AND NOT m.admin_option AND NOT COALESCE((to_jsonb(m)->>'inherit_option')::boolean,member.rolinherit) AND COALESCE((to_jsonb(m)->>'set_option')::boolean,true))
  OR NOT EXISTS(SELECT FROM pg_database WHERE datname=current_database() AND datdba=(SELECT oid FROM pg_roles WHERE rolname='ue_v2_owner'))
  THEN RAISE EXCEPTION 'EXTERNAL_PACKET_TRUSTED_INSTALLER_CONTEXT_REQUIRED';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.external-packet-installer:'||current_database(),0));`
 const expectedObjects=[...projection.tableGrants.filter(grant=>grant.role===EXTERNAL_PACKET_OWNER).flatMap(grant=>grant.privileges.map(privilege=>({schema:grant.schema,table:grant.table,column:null,privilege,grantable:false}))),...projection.columnGrants.filter(grant=>grant.role===EXTERNAL_PACKET_OWNER).flatMap(grant=>grant.columns.map(column=>({schema:grant.schema,table:grant.table,column,privilege:grant.privilege,grantable:grant.grantable??false})))]
 const {admissionQueries}=await import('../../lib/operations/catalog-admission-core.mjs')
 const objectQuery=admissionQueries.find(query=>query.name==='externalPacketObjectPrivileges')?.sql
 if(!objectQuery)throw Error('Exact packet object ACL source query required')
 const aclDifference=`EXISTS((SELECT to_jsonb(packet_acl_row) FROM (${objectQuery}) packet_acl_row EXCEPT ALL SELECT value FROM jsonb_array_elements(${literal(JSON.stringify(expectedObjects))}::jsonb)) UNION ALL (SELECT value FROM jsonb_array_elements(${literal(JSON.stringify(expectedObjects))}::jsonb) EXCEPT ALL SELECT to_jsonb(packet_acl_row) FROM (${objectQuery}) packet_acl_row))`
 const construct=`DECLARE prior jsonb;actual jsonb;BEGIN ${context}
  IF NOT(${check(expectedBefore)}) OR NOT(${columnChecks}) OR EXISTS(SELECT FROM pg_proc p WHERE p.proname=ANY(${array(names)}))
   THEN RAISE EXCEPTION 'EXTERNAL_PACKET_EXACT_SOURCE_PREIMAGE_REQUIRED';END IF;
  ${compilePacketUnusedRoleSql({rolesPreprovisioned:true})}
  GRANT USAGE ON SCHEMA public,user_management TO ${EXTERNAL_PACKET_OWNER};
  SELECT topology INTO prior FROM (${INSTALLER_OWNER_CONTEXT_QUERY}) owner_context;
  IF prior IS NULL THEN RAISE EXCEPTION 'EXTERNAL_PACKET_OWNER_TOPOLOGY_REQUIRED';END IF;
  EXECUTE ${literal(atomicProgramme)};
  IF NOT(${check(expectedAfter)}) OR (SELECT count(*) FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname IN('${EXTERNAL_PACKET_OWNER}','${CASE_AUTHORITY_READER_ROLE}'))<>${expectedAfter.length}
   OR ${aclDifference} THEN RAISE EXCEPTION 'EXTERNAL_PACKET_EXACT_SOURCE_POSTIMAGE_REQUIRED' USING DETAIL=jsonb_build_object('functionsMatch',(${check(expectedAfter)}),'ownedFunctionCount',(SELECT count(*) FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname IN('${EXTERNAL_PACKET_OWNER}','${CASE_AUTHORITY_READER_ROLE}')),'expectedCount',${expectedAfter.length},'aclDifference',${aclDifference})::text;END IF;
  SELECT topology INTO actual FROM (${INSTALLER_OWNER_CONTEXT_QUERY}) owner_context;
  IF actual IS DISTINCT FROM prior OR has_schema_privilege('${EXTERNAL_PACKET_OWNER}','public','CREATE') OR has_schema_privilege('${CASE_AUTHORITY_READER_ROLE}','public','CREATE')
   OR EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
   THEN RAISE EXCEPTION 'EXTERNAL_PACKET_ATOMIC_ROLE_TOPOLOGY_REQUIRED';END IF;
  REVOKE ALL ON FUNCTION ${signature('construct_packet')} FROM PUBLIC,${EXTERNAL_PACKET_INSTALLER_LOGIN};
  ALTER FUNCTION ${signature('construct_packet')} OWNER TO ue_v2_owner;ALTER SCHEMA ${schema} OWNER TO ue_v2_owner;
 END`
 const provisionSql=`DO $packet_provision$ BEGIN
  IF current_user<>session_user OR current_user<>'${owner}' OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper)
   OR current_database()<>${literal(databaseName)} OR to_regnamespace('${schema}') IS NOT NULL OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${EXTERNAL_PACKET_OWNER}' AND NOT(rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolcanlogin OR rolbypassrls OR rolreplication))
   OR EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='${EXTERNAL_PACKET_OWNER}')
   OR has_schema_privilege('${EXTERNAL_PACKET_OWNER}','public','CREATE') THEN RAISE EXCEPTION 'EXTERNAL_PACKET_TRUSTED_PROVISION_REQUIRED';END IF;
 END $packet_provision$;
 CREATE SCHEMA ${schema} AUTHORIZATION ${owner};GRANT USAGE ON SCHEMA ${schema} TO ${EXTERNAL_PACKET_INSTALLER_LOGIN};
 CREATE FUNCTION ${signature('construct_packet')} RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $packet_installer$${construct}$packet_installer$;
 REVOKE ALL ON FUNCTION ${signature('construct_packet')} FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION ${signature('construct_packet')} TO ${EXTERNAL_PACKET_INSTALLER_LOGIN};`
 const helperFunctions=(await projectCurrentCompilerSecurity([provisionSql],owner)).functions,helperHeaders=await projectFunctionExecutionAttributes([provisionSql])
 if(helperFunctions.length!==1||helperHeaders.length!==1)throw Error('Exact packet installer helper census differs')
 return{databaseName,prerequisiteProgrammes:base,prerequisiteFunctions:expectedBefore,sourceFunctions:expectedAfter,programme,sourceDigest:digest({databaseName,programme,before:expectedBefore,after:expectedAfter,columns,expectedObjects}),provisionSql,helperFunctions,helperHeaders,
  constructSql:`SELECT ${signature('construct_packet')};`,cleanupSql:`DROP FUNCTION ${signature('construct_packet')};DROP SCHEMA ${schema};`}
}
export async function assertExternalPacketInstallerBridge(program:Awaited<ReturnType<typeof compileExternalPacketInstallerBridge>>,execute:(sql:string)=>Promise<Record<string,unknown>[]>){
 const {admissionQueries}=await import('../../lib/operations/catalog-admission-core.mjs')
 const base=admissionQueries.find(query=>query.name==='currentFunctions');if(!base)throw Error('Exact function catalogue query required')
 const actual=await execute(base.sql.replace("n.nspname IN ('public','user_management')",`n.nspname='${schema}'`))
 const failures=[...currentFunctionViolations(program.helperFunctions,actual),...currentFunctionExecutionViolations(program.helperFunctions,program.helperHeaders,actual)]
 const namespaces=await execute(`SELECT pg_get_userbyid(n.nspowner) AS owner,(SELECT count(*)::integer FROM pg_class c WHERE c.relnamespace=n.oid) AS relations,(SELECT count(*)::integer FROM pg_type t WHERE t.typnamespace=n.oid) AS types,
  ARRAY(SELECT COALESCE(r.rolname,'PUBLIC')||':'||a.privilege_type||':'||a.is_grantable::text FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a LEFT JOIN pg_roles r ON r.oid=a.grantee WHERE a.grantee<>n.nspowner ORDER BY 1) AS grants FROM pg_namespace n WHERE n.nspname='${schema}'`)
 const expected=[EXTERNAL_PACKET_INSTALLER_LOGIN+':USAGE:false']
 if(actual.length!==1||namespaces.length!==1||namespaces[0].owner!==owner||namespaces[0].relations!==0||namespaces[0].types!==0||JSON.stringify(namespaces[0].grants)!==JSON.stringify(expected))failures.push('Exact packet trusted helper namespace/ACL differs')
 if(failures.length)throw Error('External packet trusted installer helper refused: '+failures.join('; '))
}
