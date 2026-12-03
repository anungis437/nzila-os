/** Authoring-only preserving117 DDL. This is NOT an admission/installer API.
 * A new immutable forward asset must wrap it in source-bound COMPLETE actual
 * PRE117 and immediate POST117 admission. The old V2 reference stays intact.
 */
import {createHash} from 'node:crypto'
import {compileAuthOrgBindingSql} from '../../../../packages/db/src/auth-storage-authority'
import {compileAuthorityMembershipReaderSql} from '../../lib/authority/store/platform-identity'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import prior from './case-person-identity-preimage.json'
import {compileFormalPersonIdentitySql} from './formal-person-identity'
import {compileCasePersonReviewAuthoritySql} from './case-person-review-authority'
import {CASE_PERSON_REVIEW_GUARDS} from './case-person-review-guards'
import {FORMAL_PERSON_IDENTITY_GUARDS} from './formal-person-identity-guards'
import {CASE_PRIMARY_DOMAIN_GUARDS,compileCaseDomainSupportSql} from './case-primary-domain-guards'
import {CASE_SCOPE_PHYSICAL_GUARDS} from './case-scope-physical-guards'
import {compileGuardFunction} from './physical-guard-catalog'
import {compileDeadlineReminderAuthoritySql} from './deadline-reminder-authority'
import {compilePacketReceiptAuthoritySql} from './packet-lifecycle-authority'
import {compileExternalReadSql,EXTERNAL_READ_OWNER,EXTERNAL_READ_COLUMN_GRANTS,
 EXTERNAL_PERSON_FINAL_POLICY_SQL,EXTERNAL_PERSON_COLLISION_POLICY_SQL} from '../../lib/external-resource-read/source'

const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'"
const identifier=(value:string)=>'"'+value.replaceAll('"','""')+'"'
const physical=(contracts:readonly typeof CASE_PRIMARY_DOMAIN_GUARDS[])=>contracts.flatMap(c=>c.functions)
 .map(fn=>compileGuardFunction(fn).join('\n')+`\nALTER FUNCTION public.${identifier(fn.name)}(${fn.args}) OWNER TO ue_v2_owner;`).join('\n')
export const CASE_PERSON_IDENTITY_MUTATION_SOURCE_VERSION='CASE_PERSON_IDENTITY_MUTATIONS/1'

export async function compileCasePersonIdentityMutationSource(options:{packetReceiptPresent:boolean}){
 if(typeof options?.packetReceiptPresent!=='boolean')throw Error('CASE_PERSON_SOURCE_DECLARED_PACKET_PHASE_REQUIRED')
 const programmes=[compileAuthOrgBindingSql(),compileAuthorityMembershipReaderSql(),compileFormalPersonIdentitySql(),compileCaseDomainSupportSql(),
  physical([CASE_PRIMARY_DOMAIN_GUARDS,CASE_SCOPE_PHYSICAL_GUARDS]),compileDeadlineReminderAuthoritySql(),compileExternalReadSql(),
  compileCasePersonReviewAuthoritySql(),compilePacketReceiptAuthoritySql()]
 const projected=await projectCurrentCompilerSecurity(programmes),statements=new Map<string,string>()
 for(const sql of programmes)for(const match of sql.matchAll(/CREATE FUNCTION\s+(public\."?[a-z_][a-z0-9_]*"?)\(([\s\S]*?)\)\s+RETURNS\s+[\s\S]*?\s+AS\s+\$([a-zA-Z0-9_]*)\$([\s\S]*?)\$\3\$;/g)){
  const name=match[1].replaceAll('"','').slice(7)
  if(statements.has(name))throw Error('CASE_PERSON_DUPLICATE_MUTATION_PRODUCER:'+name)
  statements.set(name,match[0])
 }
 const allChanged=prior.functions.filter(old=>{const next=projected.functions.find(fn=>fn.signature===old.signature);return next&&next.bodyDigest!==old.bodyDigest})
 if(allChanged.length!==11||allChanged.find(fn=>fn.name==='ue_load_deadline_reminder')?.bodyDigest!==prior.post113LoaderSha256)
  throw Error('CASE_PERSON_REVIEWED_MUTATION_FAMILY_CHANGED')
 for(const old of allChanged){const next=projected.functions.find(fn=>fn.signature===old.signature)!
  if(next.owner!==old.owner||JSON.stringify(next.executeAcl)!==JSON.stringify(old.executeAcl))
   throw Error('CASE_PERSON_MUTATION_OWNER_OR_ACL_CHANGED:'+old.signature)
 }
 const changed=allChanged.filter(fn=>options.packetReceiptPresent||fn.signature!==prior.optional112Signature)
 const replacements=changed.map(old=>{
  const statement=statements.get(old.name);if(!statement)throw Error('CASE_PERSON_MUTATION_SOURCE_MISSING:'+old.name)
  return `${old.owner===EXTERNAL_READ_OWNER?`GRANT CREATE ON SCHEMA public TO ${EXTERNAL_READ_OWNER}; SET LOCAL ROLE ${EXTERNAL_READ_OWNER}; `:''}
   EXECUTE ${literal(statement.replace(/^CREATE FUNCTION/,'CREATE OR REPLACE FUNCTION'))};
   ${old.owner===EXTERNAL_READ_OWNER?`SET LOCAL ROLE ue_v2_owner; REVOKE CREATE ON SCHEMA public FROM ${EXTERNAL_READ_OWNER};`:''}`
 }).join('\n')
 const grants=EXTERNAL_READ_COLUMN_GRANTS.filter(grant=>['organization_members','ue_authority_requests','grievances'].includes(grant.table))
  .map(grant=>`GRANT SELECT(${grant.select.map(identifier).join(',')}) ON public.${identifier(grant.table)} TO ${EXTERNAL_READ_OWNER};`).join('\n')
 const collision=statements.get('ue_external_source_person_id_v1');if(!collision)throw Error('CASE_PERSON_MUTATION_COLLISION_SOURCE_REQUIRED')
 const guards=[FORMAL_PERSON_IDENTITY_GUARDS,CASE_PERSON_REVIEW_GUARDS]
 const install=compileFormalPersonIdentitySql()+'\n'+compileCasePersonReviewAuthoritySql()+'\n'+grants+`
 GRANT CREATE ON SCHEMA public TO ${EXTERNAL_READ_OWNER};
 ${collision}
 CREATE POLICY ue_external_reader ON public.ue_authority_requests FOR SELECT TO ${EXTERNAL_READ_OWNER} USING(${EXTERNAL_PERSON_FINAL_POLICY_SQL});
 CREATE POLICY ue_external_reader ON public.organization_members FOR SELECT TO ${EXTERNAL_READ_OWNER} USING(organization_id::text=NULLIF(current_setting('ue.external_read_org',true),''));
 CREATE POLICY ue_external_person_collision ON public.organization_members FOR SELECT TO ${EXTERNAL_READ_OWNER} USING(${EXTERNAL_PERSON_COLLISION_POLICY_SQL});
 ALTER FUNCTION public.ue_external_source_person_id_v1(uuid) OWNER TO ${EXTERNAL_READ_OWNER};
 SET LOCAL ROLE ${EXTERNAL_READ_OWNER};
 REVOKE ALL ON FUNCTION public.ue_external_source_person_id_v1(uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system,ue_v2_owner;
 SET LOCAL ROLE ue_v2_owner;
 REVOKE CREATE ON SCHEMA public FROM ${EXTERNAL_READ_OWNER};
 `+physical(guards)+guards.flatMap(contract=>contract.triggers).map(trigger=>trigger.definition+';').join('\n')
 const preserved=prior.functions.filter(fn=>options.packetReceiptPresent||fn.signature!==prior.optional112Signature).map(fn=>fn.signature)
 const oidMap=`SELECT jsonb_object_agg(signature,to_regprocedure(signature)::oid::text)
  FROM unnest(ARRAY[${preserved.map(literal).join(',')}]::text[]) signature`
 const sql=`-- AUTHORING ONLY: requires complete source-bound PRE117 admission and POST117 admission in the new raw asset.
DO $case_person_mutations$
 DECLARE before_oids jsonb;after_oids jsonb;
 BEGIN
 IF current_user<>'ue_v2_owner' THEN RAISE EXCEPTION 'CASE_PERSON_CANONICAL_INSTALLER_REQUIRED'; END IF;
 before_oids:=(${oidMap});
 IF EXISTS(SELECT FROM jsonb_each(before_oids) value WHERE value.value='null'::jsonb)
  THEN RAISE EXCEPTION 'CASE_PERSON_EXPECTED_EXISTING_MUTATION_SOURCE_MISSING'; END IF;
 EXECUTE ${literal(install)};
 ${replacements}
 after_oids:=(${oidMap});
 IF before_oids IS DISTINCT FROM after_oids THEN RAISE EXCEPTION 'CASE_PERSON_EXISTING_FUNCTION_OID_CHANGED'; END IF;
 END $case_person_mutations$;\n`
 return Object.freeze({version:CASE_PERSON_IDENTITY_MUTATION_SOURCE_VERSION,sql,
  sqlSha256:createHash('sha256').update(sql).digest('hex'),installSha256:createHash('sha256').update(install).digest('hex'),
  changedFunctionSignatures:changed.map(fn=>fn.signature),preservedFunctionSignatures:preserved,
  packetReceiptPresent:options.packetReceiptPresent,
  qualification:'AUTHORING_SOURCE_ONLY_REQUIRES_CLOSED_COMPLETE_BOUNDARY_ADMISSION_AND_ACTUAL_CALLER_PROOF' as const})
}
