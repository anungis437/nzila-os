/** Current canonical review confidentiality. No historical migration is replayed.
 * This source policy family narrows only runtime SELECT; every fixed-purpose private reader,
 * owner, grant and physical write/audit guard keeps its existing source contract.
 */
import { ACTIVE_RECUSAL_SQL } from '../../lib/authority/common'
import { MANDATE_SCOPE_VALID_BODY } from './authority-physical-guards'
import type { SourceTable } from '../../scripts/bootstrap-v2/source'

export const REVIEW_VISIBILITY_SCOPE = ['public.ue_authority_reviews', 'public.ue_authority_events', 'public.audit_logs'] as const
export const REVIEW_VISIBILITY_POLICIES = [
  { table: 'ue_authority_reviews', name: 'ue_authority_reviews_visibility' },
  { table: 'ue_authority_events', name: 'ue_authority_events_review_visibility' },
  { table: 'audit_logs', name: 'ue_authority_review_audit_visibility' },
] as const
const actor = "NULLIF(current_setting('app.current_user_id',true),'')"
const organization = "NULLIF(current_setting('app.current_org_id',true),'')"
const tenant = `(organization_id::text=${organization} AND user_management.auth_business_org_authorized(organization_id,NULL::text[]) IS TRUE)`

const validScope = `(SELECT scope_check.valid FROM (SELECT m.scope AS scope) current_scope CROSS JOIN LATERAL (${MANDATE_SCOPE_VALID_BODY}) scope_check(valid))`

export const CURRENT_REVIEW_VISIBILITY_PREDICATE = `${tenant}
 AND ${actor} IS NOT NULL
 AND NOT (${actor}=ANY(adverse_user_ids))
 AND (opened_by=${actor} OR complainant_user_id=${actor} OR EXISTS(
   SELECT 1 FROM public.ue_authority_mandates m
   WHERE m.organization_id=ue_authority_reviews.organization_id AND m.principal_user_id=${actor}
     AND m.kind='governance_review' AND m.status='active' AND m.revoked_at IS NULL
     AND isfinite(m.effective_at) AND isfinite(m.expires_at)
     AND m.effective_at<=clock_timestamp() AND m.expires_at>clock_timestamp() AND m.expires_at>m.effective_at
     AND m.granted_by IS NOT NULL AND m.granted_by<>m.principal_user_id
     AND m.source_instrument IS NOT NULL AND length(btrim(m.source_instrument))>0
     AND cardinality(m.powers)>0 AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power IS NULL OR power='' OR power<>btrim(power))
     AND ${validScope} IS TRUE
     AND jsonb_typeof(m.scope->'resourceIds')='array'
     AND (m.scope->'resourceIds') @> jsonb_build_array(ue_authority_reviews.id::text)
     AND NOT EXISTS(SELECT FROM public.ue_authority_acceptances a WHERE a.organization_id=m.organization_id
       AND a.instrument_type='mandate' AND a.instrument_id=m.id
       AND (a.accepted_by IS DISTINCT FROM m.principal_user_id OR NOT isfinite(a.accepted_at) OR a.accepted_at>clock_timestamp()))
     AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances a
       WHERE a.organization_id=m.organization_id AND a.instrument_type='mandate' AND a.instrument_id=m.id
         AND a.accepted_by=m.principal_user_id AND isfinite(a.accepted_at) AND a.accepted_at<=clock_timestamp()))
     AND NOT EXISTS(SELECT FROM public.ue_authority_recusals rc
       WHERE rc.organization_id=ue_authority_reviews.organization_id AND rc.principal_user_id=m.principal_user_id
         AND rc.resource_type='governance_review' AND rc.resource_id=ue_authority_reviews.id AND ${ACTIVE_RECUSAL_SQL})
 ))`
export const CURRENT_REVIEW_EVENT_VISIBILITY_PREDICATE = `${tenant}
 AND (source_table<>'ue_authority_reviews' OR EXISTS(SELECT FROM public.ue_authority_reviews review
   WHERE review.id=ue_authority_events.source_id AND review.organization_id=ue_authority_events.organization_id))`

export const CURRENT_REVIEW_AUDIT_VISIBILITY_PREDICATE = `resource_type IS DISTINCT FROM 'ue_authority_reviews' OR EXISTS(
 SELECT FROM public.ue_authority_reviews review WHERE review.organization_id=audit_logs.organization_id AND review.id::text=audit_logs.resource_id)`

/** Existing owner role executes this inside the normal canonical constructor.
 * No function owner, login, membership, ACL or definer is created or broadened.
 */
export function compileCurrentReviewVisibilitySql(tables: readonly Pick<SourceTable, 'name' | 'columns' | 'source'>[]): string {
  if (!tables.some(table => table.name === 'ue_authority_reviews' || table.name === 'ue_authority_events')) return ''
  const required: Record<string, readonly string[]> = {
    audit_logs: ['organization_id', 'resource_type', 'resource_id'],
    ue_authority_reviews: ['id', 'organization_id', 'opened_by', 'complainant_user_id', 'adverse_user_ids'],
    ue_authority_events: ['organization_id', 'source_table', 'source_id'],
    ue_authority_mandates: ['id', 'organization_id', 'principal_user_id', 'kind', 'status', 'revoked_at', 'effective_at', 'expires_at', 'granted_by', 'source_instrument', 'powers', 'scope', 'requires_acceptance'],
    ue_authority_acceptances: ['organization_id', 'instrument_type', 'instrument_id', 'accepted_by', 'accepted_at'],
    ue_authority_recusals: ['organization_id', 'principal_user_id', 'resource_type', 'resource_id', 'declared_at', 'lifted_at', 'lifted_by'],
  }
  for (const [name, columns] of Object.entries(required)) {
    const selected = tables.filter(table => table.name === name)
    if (selected.length !== 1 || selected[0].source !== (name === 'audit_logs' ? 'apps/union-eyes/backend/core/models.py' : 'apps/union-eyes/db/schema/domains/ml/authority-kernel.ts') ||
        columns.some(column => !selected[0].columns.some(field => field.name === column)))
      throw Error('CURRENT_REVIEW_VISIBILITY_EXACT_SOURCE_FAMILY_REQUIRED:' + name)
  }
  return `DO $current_review_visibility$ BEGIN
    IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN('ue_authority_reviews','ue_authority_events','ue_authority_mandates','ue_authority_acceptances','ue_authority_recusals')
        AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='ue_v2_owner')<>5
      OR NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='audit_logs' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='ue_v2_owner')
      OR to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
      RAISE EXCEPTION 'CURRENT_REVIEW_VISIBILITY_CANONICAL_PREREQUISITES_REQUIRED';
    END IF;
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='union_eyes_runtime' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolcreatedb OR rolcreaterole)) THEN
      RAISE EXCEPTION 'CURRENT_REVIEW_VISIBILITY_RESTRICTED_RUNTIME_REQUIRED';
    END IF;
  END $current_review_visibility$;
  DROP POLICY IF EXISTS ue_authority_reviews_visibility ON public.ue_authority_reviews;
  CREATE POLICY ue_authority_reviews_visibility ON public.ue_authority_reviews AS RESTRICTIVE FOR SELECT TO union_eyes_runtime
    USING (${CURRENT_REVIEW_VISIBILITY_PREDICATE});
  DROP POLICY IF EXISTS ue_authority_events_review_visibility ON public.ue_authority_events;
  CREATE POLICY ue_authority_events_review_visibility ON public.ue_authority_events AS RESTRICTIVE FOR SELECT TO union_eyes_runtime
    USING (${CURRENT_REVIEW_EVENT_VISIBILITY_PREDICATE});
  DROP POLICY IF EXISTS ue_authority_review_audit_visibility ON public.audit_logs;
  CREATE POLICY ue_authority_review_audit_visibility ON public.audit_logs AS RESTRICTIVE FOR SELECT TO union_eyes_runtime
    USING (${CURRENT_REVIEW_AUDIT_VISIBILITY_PREDICATE});`
}
