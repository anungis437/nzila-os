import {HANDOFF_PACKET_PRIVATE_SOURCE_POLICY} from './handoff-packet-private-source-policy'
/** One packet-receipt purpose, not a new generic case action or alternate-principal reader. */
import { CASE_DOMAIN_AUTHORIZED_BODY } from './case-primary-domain-guards'
import { CASE_AUTHORITY_READER_ROLE, CASE_AUTHORITY_READER_SCHEMA_QUERY_FIELDS, compileCaseAuthorityReaderSchemaSql, hasBoundedCaseAuthorityReaderSchema } from './case-authority-reader-schema'
import { AUTHORITY_PHYSICAL_GUARDS } from './authority-physical-guards'
import { ROLE_CAPACITIES } from '../../lib/authority/capacity'
import { EMERGENCY_MAX_MS, EMERGENCY_MIN_JUSTIFICATION } from '../../lib/authority/common'

export const PACKET_RECEIPT_FUNCTION = 'public.ue_packet_receipt_authorized'
export const PACKET_RECEIPT_ARGUMENTS = 'scoped_org uuid, formal_case_id uuid, packet_id uuid, attestation_id uuid, packet_hash text, requested_download_id uuid DEFAULT NULL'
export const PACKET_RECEIPT_SIGNATURE = 'uuid,uuid,uuid,uuid,text,uuid'
const owner = CASE_AUTHORITY_READER_ROLE
const scopeValidator = AUTHORITY_PHYSICAL_GUARDS.functions.find(f => f.name === 'ue_authority_scope_valid')
if (!scopeValidator || scopeValidator.language !== 'sql' || scopeValidator.volatility !== 'i') throw new Error('Packet receipt needs the canonical immutable scope validator')
const scope = scopeValidator.body.trim().replace(/^SELECT\s+/i, '').replace(/\bscope\b/g, 'm.scope')
const emergencyRoles = Object.entries(ROLE_CAPACITIES).filter(([, capacities]) => capacities.some(c =>
  ['steward', 'chief_steward', 'officer', 'executive'].includes(c))).map(([role]) => `'${role}'`).join(',')
const oldActionGate = "requested_action NOT IN ('case:transition','case:close','case:disclose_to_member','case:comment','case:write_notes','case:assign')"
if (!CASE_DOMAIN_AUTHORIZED_BODY.includes(oldActionGate) || !CASE_DOMAIN_AUTHORIZED_BODY.includes('  END decision;'))
  throw new Error('Packet read source needs explicit reconciliation with the current case-domain constructor')

// Shared canonical fact geometry is source-bound, while the callable signature has no action/principal input.
// The former mutation allowlist is deliberately removed ONLY from this fixed-purpose body. Emergency
// read is an actual kernel source omitted from the mutation helper, so it must be admitted explicitly here.
export const PACKET_RECEIPT_AUTHORITY_BODY = CASE_DOMAIN_AUTHORIZED_BODY
  .replace('DECLARE actor text', () => `DECLARE row_org uuid:=scoped_org; target_case_id uuid:=formal_case_id;
  requested_action CONSTANT text:='case:read_internal'; packet record; attestation record; signature_audit_time timestamptz;
  actor text`)
  .replace(oldActionGate, "requested_action<>'case:read_internal'")
  .replace('  <<decision>>', () => `
  IF actor IS NULL OR scoped_org::text IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
    OR packet_hash IS NULL OR packet_hash !~ '^[0-9a-f]{64}$'
    OR user_management.auth_business_org_authorized(scoped_org,NULL::text[]) IS NOT TRUE THEN RETURN false; END IF;
  SELECT p.id,p.grievance_id,p.handoff_record_id,p.recipient_user_id,p.packet_sha256 INTO packet
    FROM public.grievance_handoff_packets p WHERE p.organization_id=scoped_org AND p.case_kind='grievance'
      AND p.claim_id IS NULL AND p.grievance_id=formal_case_id AND p.id=packet_id AND p.packet_sha256=packet_hash
      AND p.recipient_user_id=actor AND p.handoff_record_id IS NOT NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT r.id,r.recorded_by,r.recorded_at,r.payload,r.actor_office INTO attestation
    FROM public.grievance_representation_records r WHERE r.organization_id=scoped_org AND r.case_kind='grievance'
      AND r.claim_id IS NULL AND r.grievance_id=formal_case_id AND r.id=attestation_id
      AND r.record_kind='packet_executive_attestation' AND r.parent_record_id=packet.handoff_record_id;
  IF NOT FOUND OR attestation.payload->>'purpose' IS DISTINCT FROM 'ue-packet-executive-attestation/1'
    OR attestation.payload->>'organizationId' IS DISTINCT FROM scoped_org::text
    OR attestation.payload->>'caseKind' IS DISTINCT FROM 'grievance'
    OR attestation.payload->>'caseId' IS DISTINCT FROM formal_case_id::text
    OR attestation.payload->>'packetId' IS DISTINCT FROM packet_id::text
    OR attestation.payload->>'packetSha256' IS DISTINCT FROM packet_hash
    OR attestation.payload->>'recipientUserId' IS DISTINCT FROM actor
    OR attestation.payload->>'handoffRecordId' IS DISTINCT FROM packet.handoff_record_id::text
    OR attestation.payload->>'signedBy' IS DISTINCT FROM attestation.recorded_by
    OR attestation.payload->>'executiveOffice' IS DISTINCT FROM attestation.actor_office
    OR attestation.recorded_by=actor
    OR attestation.payload->>'seal' IS NULL OR attestation.payload->>'seal' !~ '^[0-9a-f]{64}$'
    OR attestation.recorded_at IS NULL OR NOT isfinite(attestation.recorded_at) THEN RETURN false; END IF;
  -- A transaction-start timestamp is not proof that approval preceded a concurrent download.
  -- The coupled canonical signature audit is written only AFTER source/recipient locks and the INSERT.
  SELECT min(a.created_at) INTO signature_audit_time FROM public.audit_logs a
    WHERE a.organization_id=scoped_org AND a.user_id=attestation.recorded_by AND a.resource_id::text=attestation_id::text
      AND a.action='grievance_handoff_packet.packet_executive_attestation' AND a.resource_type='grievance_representation_records'
      AND a.details->>'packetId'=packet_id::text AND a.details->>'packetSha256'=packet_hash
      AND a.details->>'recipientUserId'=actor AND a.details->>'seal'=attestation.payload->>'seal'
      AND a.details->>'operationId'=attestation.payload->>'operationId'
      AND isfinite(a.created_at) AND a.created_at>=attestation.recorded_at AND a.created_at<=clock_timestamp();
  IF signature_audit_time IS NULL
    OR NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=scoped_org AND a.user_id=actor
      AND a.resource_type='grievance_handoff_packets' AND a.resource_id::text=packet_id::text
      AND a.action='grievance_handoff_packet.download'
      AND a.details->>'sourcePacketSha256'=packet_hash AND a.details->>'recipientUserId'=actor
      AND a.details->>'attestationRecordId'=attestation_id::text AND a.details->>'attestationSeal'=attestation.payload->>'seal'
      AND a.details->>'sourceSha256'=attestation.payload->>'sourceSha256'
      AND a.created_at>signature_audit_time AND isfinite(a.created_at) AND a.created_at<=clock_timestamp()
      AND (requested_download_id IS NULL OR a.id=requested_download_id)
      AND coalesce(a.details->>'outcome','success')='success'
      AND a.details->>'archiveSha256' ~ '^[0-9a-f]{64}$'
      AND EXISTS(SELECT FROM public.audit_logs proof WHERE proof.organization_id=scoped_org AND proof.user_id=actor
        AND proof.resource_id::text=packet_id::text AND proof.resource_type='grievance_handoff_packets'
        AND proof.action='grievance_handoff_packet.download_proof' AND coalesce(proof.details->>'outcome','success')='success'
        AND proof.details->>'downloadAuditId'=a.id::text AND proof.created_at>=a.created_at AND isfinite(proof.created_at)
        AND proof.details->'evidence'->>'purpose'='ue-packet-download-evidence/1'
        AND proof.details->'evidence'->>'organizationId'=scoped_org::text AND proof.details->'evidence'->>'caseKind'='grievance'
        AND proof.details->'evidence'->>'caseId'=formal_case_id::text AND proof.details->'evidence'->>'packetId'=packet_id::text
        AND proof.details->'evidence'->>'packetSha256'=packet_hash AND proof.details->'evidence'->>'recipientUserId'=actor
        AND proof.details->'evidence'->>'downloadedBy'=actor AND proof.details->'evidence'->>'handoffRecordId'=packet.handoff_record_id::text
        AND proof.details->'evidence'->>'attestationRecordId'=attestation_id::text
        AND proof.details->'evidence'->>'attestationSeal'=attestation.payload->>'seal'
        AND proof.details->'evidence'->>'sourceSha256'=attestation.payload->>'sourceSha256'
        AND proof.details->'evidence'->>'downloadAuditId'=a.id::text
        AND proof.details->'evidence'->>'downloadNonce'=a.details->>'downloadNonce'
        AND proof.details->'evidence'->>'archiveSha256'=a.details->>'archiveSha256'
        AND proof.details->'evidence'->>'seal' ~ '^[0-9a-f]{64}$')) THEN RETURN false; END IF;
  <<decision>>`)
  .replace('SELECT id,claim_id,member_id INTO c', 'SELECT id,claim_id,member_id,metadata INTO c')
  .replace('IF NOT has_claim AND NOT has_grievance THEN EXIT decision; END IF;', `IF NOT has_grievance THEN EXIT decision; END IF;
  IF has_claim AND (c.metadata->>'escalatedGrievanceId' IS DISTINCT FROM target_case_id::text
    OR c.metadata->>'escalationKernelIdentity' IS DISTINCT FROM target_case_id::text) THEN EXIT decision; END IF;`)
  .replace('  END decision;', () => `
  IF NOT privileged AND member_role IN (${emergencyRoles}) AND EXISTS(SELECT FROM public.ue_authority_mandates m
    WHERE m.organization_id=row_org AND m.principal_user_id=actor AND m.kind='emergency_access'
      AND m.status='active' AND m.revoked_at IS NULL AND isfinite(m.effective_at) AND m.effective_at<=checked_at
      AND m.expires_at IS NOT NULL AND isfinite(m.expires_at) AND m.expires_at>checked_at AND m.expires_at>m.effective_at
      AND m.expires_at-m.effective_at<=interval '${EMERGENCY_MAX_MS} milliseconds'
      AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
      AND m.powers <@ ARRAY['read','read_internal']::text[] AND 'read_internal'=ANY(m.powers)
      AND length(btrim(m.source_instrument))>0 AND m.granted_by IS NOT NULL AND m.granted_by<>actor
      AND length(btrim(m.justification))>=${EMERGENCY_MIN_JUSTIFICATION} AND m.approved_by IS NOT NULL AND m.approved_by<>actor
      AND (${scope}) AND m.scope->'resourceIds' ? target_case_id::text
      AND NOT EXISTS(SELECT FROM public.ue_authority_acceptances invalid WHERE invalid.organization_id=row_org
        AND invalid.instrument_type='mandate' AND invalid.instrument_id=m.id AND invalid.accepted_by=actor
        AND (NOT isfinite(invalid.accepted_at) OR invalid.accepted_at>checked_at))
      AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances a WHERE a.organization_id=row_org
        AND a.instrument_type='mandate' AND a.instrument_id=m.id AND a.accepted_by=actor
        AND isfinite(a.accepted_at) AND a.accepted_at<=checked_at))) THEN allowed:=true; END IF;
  END decision;`)

export const PACKET_RECEIPT_READER_COLUMNS = {
  grievance_handoff_packets: ['id', 'organization_id', 'case_kind', 'claim_id', 'grievance_id', 'handoff_record_id', 'recipient_user_id', 'packet_sha256', 'assembled_by', 'assembled_at', 'included_documents', 'withheld_documents', 'manifest', 'content'],
  grievance_representation_records: ['id', 'organization_id', 'case_kind', 'claim_id', 'grievance_id', 'parent_record_id', 'record_kind', 'recorded_by', 'recorded_at', 'payload', 'actor_office'],
  audit_logs: ['id', 'organization_id', 'user_id', 'resource_id', 'resource_type', 'action', 'details', 'created_at'],
  claims: ['metadata'],
  ue_authority_mandates: ['justification', 'approved_by'],
} as const
export const PACKET_RECEIPT_POLICIES = [
  HANDOFF_PACKET_PRIVATE_SOURCE_POLICY,
  { table: 'grievance_handoff_packets', name: 'ue_packet_receipt_reader', predicate: `organization_id::text=NULLIF(current_setting('app.current_org_id',true),'') AND recipient_user_id=NULLIF(current_setting('app.current_user_id',true),'') AND case_kind='grievance' AND claim_id IS NULL AND user_management.auth_business_org_authorized(organization_id,NULL::text[])` },
  { table: 'grievance_representation_records', name: 'ue_packet_attestation_reader', predicate: `organization_id::text=NULLIF(current_setting('app.current_org_id',true),'') AND record_kind='packet_executive_attestation' AND payload->>'recipientUserId'=NULLIF(current_setting('app.current_user_id',true),'') AND case_kind='grievance' AND claim_id IS NULL AND user_management.auth_business_org_authorized(organization_id,NULL::text[])` },
  { table: 'audit_logs', name: 'ue_packet_download_reader', predicate: `organization_id::text=NULLIF(current_setting('app.current_org_id',true),'') AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND action='grievance_handoff_packet.download' AND resource_type='grievance_handoff_packets' AND user_management.auth_business_org_authorized(organization_id,NULL::text[])` },
  { table: 'audit_logs', name: 'ue_packet_signature_audit_reader', predicate: `organization_id::text=NULLIF(current_setting('app.current_org_id',true),'') AND action='grievance_handoff_packet.packet_executive_attestation' AND resource_type='grievance_representation_records' AND details->>'recipientUserId'=NULLIF(current_setting('app.current_user_id',true),'') AND user_management.auth_business_org_authorized(organization_id,NULL::text[])` },
  { table: 'audit_logs', name: 'ue_packet_download_proof_reader', predicate: `organization_id::text=NULLIF(current_setting('app.current_org_id',true),'') AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND action='grievance_handoff_packet.download_proof' AND resource_type='grievance_handoff_packets' AND user_management.auth_business_org_authorized(organization_id,NULL::text[])` },
] as const

/** Additive source producer. Installation/upgrade is admitted through the existing canonical attested installer. */
export function compilePacketReceiptAuthoritySql() {
  return `DO $packet_prerequisites$ BEGIN
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolinherit OR rolcanlogin OR rolcreatedb OR rolcreaterole))
      OR has_schema_privilege('${owner}','public','CREATE') THEN RAISE EXCEPTION 'Existing bounded receipt reader authority is required'; END IF;
    IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL
      THEN RAISE EXCEPTION 'Canonical live-session organization authority is required'; END IF;
    IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_packet_receipt_authorized')
      THEN RAISE EXCEPTION 'Existing packet receipt companion requires exact attested reconciliation'; END IF;
  END $packet_prerequisites$;
  ${compileCaseAuthorityReaderSchemaSql()}
  ${Object.entries(PACKET_RECEIPT_READER_COLUMNS).map(([table, columns]) => `GRANT SELECT(${columns.join(',')}) ON public.${table} TO ${owner};`).join('\n')}
  ${PACKET_RECEIPT_POLICIES.map(p => `CREATE POLICY ${p.name} ON public.${p.table} FOR SELECT TO ${owner} USING (${p.predicate});`).join('\n')}
  GRANT CREATE ON SCHEMA public TO ${owner};
  CREATE FUNCTION ${PACKET_RECEIPT_FUNCTION}(${PACKET_RECEIPT_ARGUMENTS}) RETURNS boolean LANGUAGE plpgsql VOLATILE
    SECURITY DEFINER SET search_path=pg_catalog AS $packet_receipt$${PACKET_RECEIPT_AUTHORITY_BODY}$packet_receipt$;
  ALTER FUNCTION ${PACKET_RECEIPT_FUNCTION}(${PACKET_RECEIPT_SIGNATURE}) OWNER TO ${owner};
  REVOKE ALL ON FUNCTION ${PACKET_RECEIPT_FUNCTION}(${PACKET_RECEIPT_SIGNATURE}) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
  GRANT EXECUTE ON FUNCTION ${PACKET_RECEIPT_FUNCTION}(${PACKET_RECEIPT_SIGNATURE}) TO union_eyes_runtime;
  REVOKE CREATE ON SCHEMA public FROM ${owner};`
}

/** Source-owned deparse observed in controlled PGlite; actual PG catalogue parity remains a native gate. */
export const PACKET_RECEIPT_EXPECTED_POLICIES = [
  {schemaname:'public',tablename:'grievance_handoff_packets',policyname:HANDOFF_PACKET_PRIVATE_SOURCE_POLICY.name,
   permissive:'PERMISSIVE',roles:[owner],cmd:'SELECT',
   qual:"(((organization_id)::text = NULLIF(current_setting('ue.handoff_packet_source_org'::text, true), ''::text)) AND (((id)::text = NULLIF(current_setting('ue.handoff_packet_source_id'::text, true), ''::text)) OR ((COALESCE(grievance_id, claim_id))::text = NULLIF(current_setting('ue.handoff_packet_source_case'::text, true), ''::text))))",with_check:null},
  {
    "schemaname": "public",
    "tablename": "grievance_representation_records",
    "policyname": "ue_packet_attestation_reader",
    "permissive": "PERMISSIVE",
    "roles": [
      "nzila_auth_org_authority_reader"
    ],
    "cmd": "SELECT",
    "qual": "(((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND (record_kind = 'packet_executive_attestation'::text) AND ((payload ->> 'recipientUserId'::text) = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND (case_kind = 'grievance'::text) AND (claim_id IS NULL) AND user_management.auth_business_org_authorized(organization_id, NULL::text[]))",
    "with_check": null
  },
  {
    "schemaname": "public",
    "tablename": "audit_logs",
    "policyname": "ue_packet_download_proof_reader",
    "permissive": "PERMISSIVE",
    "roles": [
      "nzila_auth_org_authority_reader"
    ],
    "cmd": "SELECT",
    "qual": "(((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND ((user_id)::text = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND ((action)::text = 'grievance_handoff_packet.download_proof'::text) AND ((resource_type)::text = 'grievance_handoff_packets'::text) AND user_management.auth_business_org_authorized(organization_id, NULL::text[]))",
    "with_check": null
  },
  {
    "schemaname": "public",
    "tablename": "audit_logs",
    "policyname": "ue_packet_download_reader",
    "permissive": "PERMISSIVE",
    "roles": [
      "nzila_auth_org_authority_reader"
    ],
    "cmd": "SELECT",
    "qual": "(((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND ((user_id)::text = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND ((action)::text = 'grievance_handoff_packet.download'::text) AND ((resource_type)::text = 'grievance_handoff_packets'::text) AND user_management.auth_business_org_authorized(organization_id, NULL::text[]))",
    "with_check": null
  },
  {
    "schemaname": "public",
    "tablename": "grievance_handoff_packets",
    "policyname": "ue_packet_receipt_reader",
    "permissive": "PERMISSIVE",
    "roles": [
      "nzila_auth_org_authority_reader"
    ],
    "cmd": "SELECT",
    "qual": "(((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND (recipient_user_id = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND (case_kind = 'grievance'::text) AND (claim_id IS NULL) AND user_management.auth_business_org_authorized(organization_id, NULL::text[]))",
    "with_check": null
  },
  {
    "schemaname": "public",
    "tablename": "audit_logs",
    "policyname": "ue_packet_signature_audit_reader",
    "permissive": "PERMISSIVE",
    "roles": [
      "nzila_auth_org_authority_reader"
    ],
    "cmd": "SELECT",
    "qual": "(((organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND ((action)::text = 'grievance_handoff_packet.packet_executive_attestation'::text) AND ((resource_type)::text = 'grievance_representation_records'::text) AND ((details ->> 'recipientUserId'::text) = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND user_management.auth_business_org_authorized(organization_id, NULL::text[]))",
    "with_check": null
  }
] as const

const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'"
const policyNames = PACKET_RECEIPT_POLICIES.map(p => literal(p.name)).join(',')
const columnsGranted = Object.entries(PACKET_RECEIPT_READER_COLUMNS).flatMap(([table, columns]) =>
  columns.map(column => `has_column_privilege('${owner}','public.${table}','${column}','SELECT')`)).join(' AND ')
export const PACKET_RECEIPT_CATALOG_QUERY = `SELECT p.oid::text,p.prosecdef,p.provolatile,p.proconfig,p.prosrc,p.proargnames,
  p.proleakproof,p.proretset,p.proisstrict,p.proargtypes::text argument_types,p.pronargdefaults,pg_get_expr(p.proargdefaults,0) argument_defaults,p.prorettype::regtype::text return_type,
  l.lanname language,pg_get_userbyid(p.proowner) owner,r.rolname role,
  ${CASE_AUTHORITY_READER_SCHEMA_QUERY_FIELDS},
  (${columnsGranted}) AS reader_columns_present,
  EXISTS(SELECT FROM pg_roles owner WHERE owner.rolname='${owner}' AND NOT(owner.rolsuper OR owner.rolbypassrls OR owner.rolinherit OR owner.rolcanlogin OR owner.rolcreatedb OR owner.rolcreaterole)) reader_role_safe,
  has_function_privilege(r.oid,p.oid,'EXECUTE') allowed,has_function_privilege('public',p.oid,'EXECUTE') public_execute,
  NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.privilege_type='EXECUTE'
    AND (a.grantee NOT IN(p.proowner,(SELECT oid FROM pg_roles WHERE rolname='union_eyes_runtime'))
    OR (a.is_grantable AND a.grantee<>p.proowner))) exact_execute_acl,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('schemaname',s.schemaname,'tablename',s.tablename,'policyname',s.policyname,
    'permissive',s.permissive,'roles',s.roles::text[],'cmd',s.cmd,'qual',s.qual,'with_check',s.with_check) ORDER BY s.policyname),'[]'::jsonb)
    FROM pg_policies s WHERE s.schemaname='public' AND (s.policyname IN(${policyNames})
      OR (s.tablename IN('grievance_handoff_packets','grievance_representation_records') AND '${owner}'=ANY(s.roles)))) policies
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang CROSS JOIN pg_roles r
  WHERE n.nspname='public' AND p.proname='ue_packet_receipt_authorized'
    AND r.rolname IN('union_eyes_runtime','union_eyes_system','${owner}')`
const normal = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
export function packetReceiptAuthorityViolations(rows: Record<string, unknown>[]): string[] {
  const roles = ['union_eyes_runtime', 'union_eyes_system', owner]
  if (rows.length !== roles.length || new Set(rows.map(r => r.oid)).size !== 1)
    return ['packet receipt: absent, overloaded or duplicate function identity']
  const failures: string[] = []
  for (const role of roles) {
    const row = rows.find(r => r.role === role)
    if (!row || row.owner !== owner || !hasBoundedCaseAuthorityReaderSchema(row) || row.reader_role_safe !== true
      || row.reader_columns_present !== true || row.prosecdef !== true || row.provolatile !== 'v'
      || row.proleakproof !== false || row.proretset !== false || row.proisstrict !== false
      || row.argument_types !== '2950 2950 2950 2950 25 2950' || row.pronargdefaults !== 1 || row.argument_defaults !== 'NULL::uuid' || row.return_type !== 'boolean' || row.language !== 'plpgsql'
      || JSON.stringify(row.proargnames) !== JSON.stringify(['scoped_org', 'formal_case_id', 'packet_id', 'attestation_id', 'packet_hash', 'requested_download_id'])
      || JSON.stringify(row.proconfig) !== JSON.stringify(['search_path=pg_catalog'])
      || normal(row.prosrc) !== normal(PACKET_RECEIPT_AUTHORITY_BODY) || row.exact_execute_acl !== true
      || row.public_execute !== false || row.allowed !== (role !== 'union_eyes_system'))
      failures.push(`${role}: packet receipt function body, identity or authority differs`)
    if (!Array.isArray(row?.policies) || row.policies.length !== PACKET_RECEIPT_EXPECTED_POLICIES.length) {
      failures.push(`${role}: exact packet receipt reader policies missing or broadened`)
      continue
    }
    for (const expected of PACKET_RECEIPT_EXPECTED_POLICIES) {
      const actual = row.policies.find((p: Record<string, unknown>) => p.policyname === expected.policyname)
      if (!actual || actual.schemaname !== expected.schemaname || actual.tablename !== expected.tablename
        || actual.cmd !== expected.cmd || actual.permissive !== expected.permissive
        || JSON.stringify(actual.roles) !== JSON.stringify(expected.roles) || actual.with_check !== null
        || normal(actual.qual) !== normal(expected.qual)) failures.push(`${role}:${expected.policyname}: packet purpose policy differs`)
    }
  }
  return failures
}
