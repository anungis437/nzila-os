/** Durable deadline-specific machine intent. Existing reminder queue + authority ledger; no copied human session or raw auth grant. */
import { createHash } from 'node:crypto'
import {readStructuralCasePersonSql} from './formal-person-identity'
import { CASE_DOMAIN_AUTHORIZED_BODY } from './case-primary-domain-guards'
import { QUEUED_CASE_MAIL_LOCK_BODY } from './queued-case-mail'
import { ROLE_CAPACITIES } from '../../lib/authority/capacity'
import { ACTIVE_CASE_RESPONDENT_SQL, ACTIVE_RECUSAL_SQL } from '../../lib/authority/common'
import {
  CASE_AUTHORITY_READER_ROLE,
  CASE_AUTHORITY_READER_SCHEMA_QUERY_FIELDS,
  hasBoundedCaseAuthorityReaderSchema,
} from './case-authority-reader-schema'

export const DEADLINE_REMINDER_OPERATION = 'ue.deadline-reminder.intent/1'
export const DEADLINE_REMINDER_MACHINE_ACTOR = 'machine:deadline-reminder-v1'
export const DEADLINE_REMINDER_OWNER = CASE_AUTHORITY_READER_ROLE
const handlerRoles = Object.keys(ROLE_CAPACITIES)
  .filter((role) =>
    ROLE_CAPACITIES[role].some((cap) => ['steward', 'chief_steward', 'officer'].includes(cap)),
  )
  .map((role) => `'${role}'`)
  .join(',')
const memberRoles = Object.keys(ROLE_CAPACITIES)
  .map((role) => `'${role}'`)
  .join(',')
const names = ['reminder', 'deadline', 'org', 'case', 'recipient'] as const
const settings = (name: string) => `NULLIF(current_setting('ue.deadline_${name}',true),'')`
const save = names
  .map((name) => `prior_${name} text:=current_setting('ue.deadline_${name}',true);`)
  .join('\n')
const restore = names
  .map((name) => `PERFORM set_config('ue.deadline_${name}',COALESCE(prior_${name},''),true);`)
  .join('\n')
const clear = names.map((name) => `PERFORM set_config('ue.deadline_${name}','',true);`).join('\n')
const scope = `organization_id::text=${settings('org')}`
const utc = (value: string) =>
  `to_char(${value} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
const boundReminder = `jsonb_build_object('id',q.id,'organizationId',q.organization_id,'sourceTable',q.source_table,'sourceDeadlineId',q.source_deadline_id,
  'recipientId',q.recipient_user_id,'recipientRole',q.recipient_role,'recipientEmail',q.recipient_email,'recipientEmailHash',q.recipient_email_hash,
  'createdAt',${utc('q.created_at')},'scheduledFor',${utc('q.scheduled_for')},'offsetDays',q.offset_days,'kind',q.reminder_kind,'timezone',q.timezone,'template',q.message_template,'subject',q.message_subject)`

/** Private loader uses only internally established row/source/recipient bounds. Its locks survive through dispatch settlement. */
export const DEADLINE_REMINDER_LOAD_BODY = `
#variable_conflict use_variable
DECLARE q record; d record; c record; g record; s record; recipient record; has_claim boolean; has_grievance boolean;
  case_id uuid; org uuid; represented text; recorded_represented text; person_identity jsonb; member_role text; checked_at timestamptz; adverse jsonb; relationships jsonb;
  source_binding jsonb; actor text:=NULLIF(current_setting('app.current_user_id',true),'');
BEGIN
  IF candidate IS NULL THEN
    SELECT id::uuid AS id,organization_id::uuid AS organization_id,source_table::text AS source_table,source_deadline_id::uuid AS source_deadline_id,recipient_user_id::text AS recipient_user_id,
      recipient_role::text AS recipient_role,recipient_email::text AS recipient_email,recipient_email_hash::text AS recipient_email_hash,
      scheduled_for::timestamptz AS scheduled_for,offset_days::integer AS offset_days,reminder_kind::text AS reminder_kind,timezone::text AS timezone,
      message_template::text AS message_template,message_subject::text AS message_subject,created_at::timestamptz AS created_at,status::text AS status INTO q
      FROM public.deadline_reminders WHERE id=reminder_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSE
    IF reminder_id IS NOT NULL THEN RETURN NULL; END IF;
    SELECT * INTO q FROM jsonb_to_record(candidate) AS x(id uuid,organization_id uuid,source_table text,source_deadline_id uuid,
      recipient_user_id text,recipient_role text,recipient_email text,recipient_email_hash text,scheduled_for timestamptz,offset_days integer,
      reminder_kind text,timezone text,message_template text,message_subject text,created_at timestamptz,status text);
  END IF;
  IF q.recipient_user_id IS NULL OR length(q.recipient_user_id) NOT BETWEEN 1 AND 255
    OR q.recipient_user_id<>btrim(q.recipient_user_id) OR q.recipient_user_id ~ '[[:cntrl:]]'
    OR q.status IS NULL OR q.status NOT IN ('pending','claimed') OR q.created_at IS NULL OR NOT isfinite(q.created_at) OR q.created_at>clock_timestamp()
    OR q.scheduled_for IS NULL OR NOT isfinite(q.scheduled_for) THEN RETURN NULL; END IF;
  org:=q.organization_id;
  PERFORM set_config('ue.deadline_org',org::text,true);
  PERFORM set_config('ue.deadline_deadline',q.source_deadline_id::text,true);
  PERFORM set_config('ue.deadline_recipient',q.recipient_user_id,true);
  IF q.source_table='claim_deadlines' THEN
    SELECT id::uuid AS id,claim_id::uuid AS parent_id,organization_id::uuid AS organization_id,deadline_type::text AS deadline_type,
      due_date::timestamptz AS due_date,status::text AS status,superseded_at::timestamptz AS superseded_at,confirmation_status::text AS confirmation_status,
      confirmed_at::timestamptz AS confirmed_at,confirmed_by::text AS confirmed_by,calculated_due_date::timestamptz AS calculated_due_date,
      calculation_provenance::jsonb AS calculation_provenance,override_due_date::timestamptz AS override_due_date,reminder_days::integer[] AS reminder_days INTO d
      FROM public.claim_deadlines WHERE id=q.source_deadline_id AND organization_id=org;
  ELSIF q.source_table='grievance_deadlines' THEN
    SELECT gd.id::uuid AS id,gd.grievance_id::uuid AS parent_id,parent_grievance.organization_id::uuid AS organization_id,gd.deadline_type::text AS deadline_type,
      gd.due_date::timestamptz AS due_date,gd.status::text AS status,gd.superseded_at::timestamptz AS superseded_at,gd.confirmation_status::text AS confirmation_status,
      gd.confirmed_at::timestamptz AS confirmed_at,gd.confirmed_by::text AS confirmed_by,gd.calculated_due_date::timestamptz AS calculated_due_date,
      gd.calculation_provenance::jsonb AS calculation_provenance,gd.override_due_date::timestamptz AS override_due_date,gd.reminder_days::integer[] AS reminder_days INTO d
      FROM public.grievance_deadlines gd JOIN public.grievances parent_grievance ON parent_grievance.id=gd.grievance_id
      WHERE gd.id=q.source_deadline_id AND parent_grievance.organization_id=org;
  ELSE RETURN NULL; END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  case_id:=d.parent_id;
  IF dispatch_lock THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0))
      FROM (SELECT DISTINCT person FROM unnest(ARRAY[actor,q.recipient_user_id]) person WHERE person IS NOT NULL ORDER BY person) people;
  END IF;
  -- Semantic lock levels match case authorization and source writers; UUID order across levels is unsafe.
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||case_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||q.source_deadline_id::text,0));
  PERFORM set_config('ue.deadline_case',case_id::text,true);
  checked_at:=clock_timestamp();
  -- Re-read the source after writer locks; a stale pre-lock image never authorizes a dispatch.
  IF q.source_table='claim_deadlines' THEN
    SELECT id::uuid AS id,claim_id::uuid AS parent_id,organization_id::uuid AS organization_id,deadline_type::text AS deadline_type,
      due_date::timestamptz AS due_date,status::text AS status,superseded_at::timestamptz AS superseded_at,confirmation_status::text AS confirmation_status,
      confirmed_at::timestamptz AS confirmed_at,confirmed_by::text AS confirmed_by,calculated_due_date::timestamptz AS calculated_due_date,
      calculation_provenance::jsonb AS calculation_provenance,override_due_date::timestamptz AS override_due_date,reminder_days::integer[] AS reminder_days INTO d
      FROM public.claim_deadlines WHERE id=q.source_deadline_id AND organization_id=org AND claim_id=case_id;
  ELSE
    SELECT gd.id::uuid AS id,gd.grievance_id::uuid AS parent_id,parent_grievance.organization_id::uuid AS organization_id,gd.deadline_type::text AS deadline_type,
      gd.due_date::timestamptz AS due_date,gd.status::text AS status,gd.superseded_at::timestamptz AS superseded_at,gd.confirmation_status::text AS confirmation_status,
      gd.confirmed_at::timestamptz AS confirmed_at,gd.confirmed_by::text AS confirmed_by,gd.calculated_due_date::timestamptz AS calculated_due_date,
      gd.calculation_provenance::jsonb AS calculation_provenance,gd.override_due_date::timestamptz AS override_due_date,gd.reminder_days::integer[] AS reminder_days INTO d
      FROM public.grievance_deadlines gd JOIN public.grievances parent_grievance ON parent_grievance.id=gd.grievance_id
      WHERE gd.id=q.source_deadline_id AND gd.grievance_id=case_id AND parent_grievance.organization_id=org;
  END IF;
  IF NOT FOUND OR NOT COALESCE(d.status IN ('pending','extended','missed'),false) OR d.superseded_at IS NOT NULL OR NOT COALESCE(d.confirmation_status IN ('HUMAN_CONFIRMED','SYSTEM_CALCULATED','OVERRIDDEN'),false)
    OR d.due_date IS NULL OR NOT isfinite(d.due_date) OR (d.override_due_date IS NOT NULL AND d.override_due_date IS DISTINCT FROM d.due_date)
    OR (d.confirmation_status IN ('HUMAN_CONFIRMED','OVERRIDDEN') AND (d.confirmed_at IS NULL OR NOT isfinite(d.confirmed_at)
      OR d.confirmed_at>checked_at OR NULLIF(btrim(d.confirmed_by),'') IS NULL))
    OR (d.confirmation_status='OVERRIDDEN' AND d.override_due_date IS NULL)
    OR (d.confirmation_status='SYSTEM_CALCULATED' AND (d.due_date IS DISTINCT FROM COALESCE(d.override_due_date,d.calculated_due_date) OR d.calculated_due_date IS NULL OR NOT isfinite(d.calculated_due_date)
      OR d.calculation_provenance IS NULL OR COALESCE(d.calculation_provenance->>'evidenceDigest','') !~ '^[a-f0-9]{64}$')) THEN RETURN NULL; END IF;
  IF d.deadline_type LIKE 'procedural:%' AND EXISTS(SELECT FROM public.grievance_procedural_exceptions e
    WHERE e.organization_id=org AND e.status='open' AND e.clock_key IN (substr(d.deadline_type,length('procedural:')+1),'case_applicability')
      AND ((q.source_table='claim_deadlines' AND e.case_kind='claim' AND e.claim_id=case_id AND e.grievance_id IS NULL)
        OR (q.source_table='grievance_deadlines' AND e.case_kind='grievance' AND e.grievance_id=case_id AND e.claim_id IS NULL))) THEN
    RETURN jsonb_build_object('deniedReason','PROCEDURAL_REVIEW_REQUIRED'); END IF;
  IF q.offset_days IS NULL OR q.offset_days<0 OR q.offset_days>365 OR NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=q.timezone)
    OR q.reminder_kind NOT IN ('upcoming','overdue') THEN RETURN NULL; END IF;
  IF q.reminder_kind='upcoming' AND (NOT COALESCE(q.offset_days=ANY(d.reminder_days),false)
    OR q.scheduled_for IS DISTINCT FROM (((d.due_date AT TIME ZONE q.timezone)-make_interval(days=>q.offset_days)) AT TIME ZONE q.timezone)) THEN RETURN NULL; END IF;
  IF q.reminder_kind='overdue' AND (q.offset_days<>0 OR d.due_date>checked_at OR q.scheduled_for<d.due_date) THEN RETURN NULL; END IF;
  SELECT claim_id,organization_id,member_id,created_at,metadata INTO c FROM public.claims WHERE claim_id=case_id AND organization_id=org;
  has_claim:=FOUND;
  SELECT id,organization_id,represented_member_user_id,created_at,has_legal_implications,is_confidential INTO g
    FROM public.grievances WHERE id=case_id AND organization_id=org; has_grievance:=FOUND;
  SELECT id,case_id,claim_id,grievance_id,grievance_mirror_id,mirror_recorded_at,mirror_recorded_by INTO s
    FROM public.case_authority_scopes a WHERE a.organization_id=org AND a.case_id=case_id;
  IF NOT has_claim AND NOT has_grievance THEN RETURN NULL; END IF;
  IF has_claim AND has_grievance THEN
    IF s.id IS NULL OR s.claim_id IS DISTINCT FROM case_id OR s.grievance_id IS NOT NULL OR s.grievance_mirror_id IS DISTINCT FROM case_id
      OR s.mirror_recorded_at IS NULL OR NOT isfinite(s.mirror_recorded_at) OR s.mirror_recorded_at>checked_at
      OR NULLIF(btrim(s.mirror_recorded_by),'') IS NULL OR c.metadata->>'escalatedGrievanceId' IS DISTINCT FROM case_id::text
      OR c.metadata->>'escalationKernelIdentity' IS DISTINCT FROM case_id::text OR g.represented_member_user_id IS DISTINCT FROM c.member_id THEN RETURN NULL; END IF;
    IF q.source_table='claim_deadlines' THEN RETURN NULL; END IF;
  ELSIF s.id IS NOT NULL AND ((has_claim AND s.claim_id IS DISTINCT FROM case_id) OR (has_grievance AND s.grievance_id IS DISTINCT FROM case_id)) THEN RETURN NULL; END IF;
  IF NOT (has_claim AND has_grievance) AND s.grievance_mirror_id IS NOT NULL THEN RETURN NULL; END IF;
  IF has_claim AND NOT has_grievance AND (c.metadata->>'escalatedGrievanceId' IS NOT NULL OR c.metadata->>'escalationKernelIdentity' IS NOT NULL) THEN RETURN NULL; END IF;
  IF (q.source_table='claim_deadlines' AND NOT has_claim) OR (q.source_table='grievance_deadlines' AND NOT has_grievance) THEN RETURN NULL; END IF;
  recorded_represented:=CASE WHEN has_claim THEN c.member_id ELSE g.represented_member_user_id END;
  represented:=recorded_represented;
  IF NOT has_claim THEN
    ${readStructuralCasePersonSql('org','case_id','person_identity')}
    represented:=CASE WHEN (person_identity->>'consistent')::boolean IS TRUE THEN person_identity->>'canonicalUserId' ELSE NULL END;
  END IF;
  SELECT m.role,u.email,u.locale INTO recipient FROM user_management.organization_users m JOIN user_management.users u USING(user_id)
    WHERE m.organization_id=org AND m.user_id=q.recipient_user_id AND m.is_active AND u.is_active AND u.lifecycle_state='active' AND u.email_verified;
  IF NOT FOUND OR (SELECT count(*) FROM user_management.organization_users WHERE organization_id=org AND user_id=q.recipient_user_id)<>1 THEN RETURN NULL; END IF;
  IF recipient.email IS NULL OR lower(btrim(recipient.email))<>lower(btrim(q.recipient_email))
    OR encode(sha256(convert_to(lower(btrim(recipient.email)),'UTF8')),'hex') IS DISTINCT FROM q.recipient_email_hash THEN
    RETURN jsonb_build_object('deniedReason','RECIPIENT_CHANGED'); END IF;
  member_role:=recipient.role;
  SELECT COALESCE(jsonb_agg(respondent_user_id),'[]'::jsonb) INTO adverse FROM public.case_respondents
    WHERE organization_id=org AND scope_id=s.id AND ${ACTIVE_CASE_RESPONDENT_SQL.replaceAll('clock_timestamp()', 'checked_at')};
  IF adverse ? q.recipient_user_id OR EXISTS(SELECT FROM public.ue_authority_recusals WHERE organization_id=org
    AND principal_user_id=q.recipient_user_id AND resource_type='case' AND resource_id=case_id
    AND ${ACTIVE_RECUSAL_SQL.replaceAll('clock_timestamp()', 'checked_at').replaceAll('statement_timestamp()', 'checked_at')}) THEN RETURN NULL; END IF;
  IF q.recipient_role='grievor' THEN
    IF represented IS DISTINCT FROM q.recipient_user_id OR NOT COALESCE(member_role IN (${memberRoles}),false)
      OR (has_grievance AND COALESCE(g.has_legal_implications,false)) THEN RETURN NULL; END IF;
  ELSIF q.recipient_role IN ('assigned_officer','assigned_steward') THEN
    IF NOT COALESCE(member_role IN (${handlerRoles}),false) OR NOT EXISTS(SELECT FROM public.ue_authority_resource_relationships r
      WHERE r.organization_id=org AND r.principal_user_id=q.recipient_user_id AND r.resource_type='case' AND r.resource_id=case_id
        AND r.relation IN ('owner','assignee') AND r.origin='explicit' AND r.granted_by IS NOT NULL AND r.granted_by<>r.principal_user_id
        AND r.status='active' AND r.revoked_at IS NULL AND isfinite(r.effective_at) AND r.effective_at<=checked_at
        AND (r.expires_at IS NULL OR (isfinite(r.expires_at) AND r.expires_at>checked_at AND r.expires_at>r.effective_at))
        AND (NOT COALESCE(g.has_legal_implications,false) OR r.privileged_access)) THEN RETURN NULL; END IF;
  ELSE RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO relationships FROM (
    SELECT id,organization_id,principal_user_id,resource_type,resource_id,relation,permissions,privileged_access,origin,granted_by,status,effective_at,expires_at,revoked_at
      FROM public.ue_authority_resource_relationships WHERE organization_id=org AND principal_user_id=q.recipient_user_id AND resource_type='case' AND resource_id=case_id) r;
  source_binding:=jsonb_build_object('reminder',${boundReminder},'caseId',case_id,'representedMember',CASE WHEN q.recipient_role='grievor' THEN represented ELSE recorded_represented END,
    'dueDate',${utc('d.due_date')},'deadlineType',d.deadline_type,'confirmation',d.confirmation_status,'confirmedAt',${utc('d.confirmed_at')},'confirmedBy',d.confirmed_by,
    'calculatedDue',${utc('d.calculated_due_date')},'overrideDue',${utc('d.override_due_date')},'provenance',d.calculation_provenance,'offsets',d.reminder_days);
  IF q.recipient_role='grievor' AND person_identity->>'identityLineageSha256' IS NOT NULL THEN
    source_binding:=source_binding||jsonb_build_object('identityLineageSha256',person_identity->>'identityLineageSha256');
  END IF;
  RETURN jsonb_build_object('organizationId',org,'caseId',case_id,'userId',q.recipient_user_id,'membershipRole',member_role,
    'representedMemberUserId',represented,'caseCreatedAt',CASE WHEN has_claim THEN c.created_at ELSE g.created_at END,
    'relationships',relationships,'checkedAt',checked_at,'recipientEmail',lower(btrim(recipient.email)),'recipientLocale',recipient.locale,
    'sourceHash',encode(sha256(convert_to(source_binding::text,'UTF8')),'hex'),'dueDate',d.due_date,'sourceTable',q.source_table,'sourceDeadlineId',q.source_deadline_id,
    'resource',jsonb_build_object('kind','case','id',case_id,'organizationId',org,'unitId',NULL,'territoryId',NULL,
      'classification',CASE WHEN has_grievance AND COALESCE(g.has_legal_implications,false) THEN 'privileged' ELSE 'standard' END,
      'confidential',CASE WHEN has_grievance THEN COALESCE(g.is_confidential,false) ELSE false END,'counselControlled',false,'adverseUserIds',adverse));
END;
`

/** Exact machine source projection; candidate snapshots are private ephemeral records, never queue rows or capabilities. */
export const DEADLINE_REMINDER_CANDIDATES_BODY = `
#variable_conflict use_variable
DECLARE ${save}
  d record; candidate record; context jsonb; snapshot jsonb; org uuid:=target_org; case_id uuid;
  represented text; person_identity jsonb; owners text[]; checked_at timestamptz; recipients jsonb:='[]'; skipped jsonb:='[]';
  offset_days integer; scheduled_for timestamptz; kind text;
BEGIN
  ${clear}
  IF current_setting('role',true)<>'union_eyes_system' OR NULLIF(current_setting('app.current_user_id',true),'') IS NOT NULL
    OR target_org IS NULL OR source_id IS NULL OR source_kind NOT IN ('claim_deadlines','grievance_deadlines') THEN
    RAISE EXCEPTION 'DEADLINE_RECIPIENT_DISCOVERY_DENIED' USING ERRCODE='42501'; END IF;
  PERFORM set_config('ue.deadline_org',org::text,true);
  PERFORM set_config('ue.deadline_deadline',source_id::text,true);
  IF source_kind='claim_deadlines' THEN
    SELECT claim_id AS parent_id,due_date,reminder_days INTO d FROM public.claim_deadlines WHERE id=source_id AND organization_id=org;
  ELSE
    SELECT gd.grievance_id AS parent_id,gd.due_date,gd.reminder_days INTO d FROM public.grievance_deadlines gd
      JOIN public.grievances g ON g.id=gd.grievance_id WHERE gd.id=source_id AND g.organization_id=org;
  END IF;
  IF NOT FOUND THEN ${restore} RETURN NULL; END IF;
  case_id:=d.parent_id;
  PERFORM set_config('ue.deadline_case',case_id::text,true);
  -- Planning holds source levels only. Contact changes remain harmless: final dispatch rechecks under principal locks.
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||case_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||source_id::text,0));
  checked_at:=clock_timestamp();
  IF source_kind='claim_deadlines' THEN SELECT member_id INTO represented FROM public.claims WHERE claim_id=case_id AND organization_id=org;
  ELSE
    ${readStructuralCasePersonSql('org','case_id','person_identity')}
    represented:=CASE WHEN (person_identity->>'consistent')::boolean IS TRUE THEN person_identity->>'canonicalUserId' ELSE NULL END;
  END IF;
  SELECT COALESCE(array_agg(DISTINCT principal_user_id ORDER BY principal_user_id),ARRAY[]::text[]) INTO owners
    FROM public.ue_authority_resource_relationships r WHERE r.organization_id=org AND r.resource_type='case' AND r.resource_id=case_id
      AND r.relation IN ('owner','assignee') AND r.origin='explicit' AND r.granted_by IS NOT NULL AND r.granted_by<>r.principal_user_id
      AND r.status='active' AND r.revoked_at IS NULL AND NOT EXISTS(SELECT FROM public.ue_authority_recusals z WHERE z.organization_id=org AND z.principal_user_id=r.principal_user_id AND z.resource_type='case' AND z.resource_id=case_id AND ${ACTIVE_RECUSAL_SQL.replaceAll('clock_timestamp()', 'checked_at').replaceAll('statement_timestamp()', 'checked_at')}) AND isfinite(r.effective_at) AND r.effective_at<=checked_at
      AND (r.expires_at IS NULL OR (isfinite(r.expires_at) AND r.expires_at>checked_at AND r.expires_at>r.effective_at));
  -- Source validation below re-reads the represented identity and rejects any changed parent/phase/date.
  kind:=CASE WHEN d.due_date<=checked_at THEN 'overdue' ELSE 'upcoming' END;
  SELECT value INTO offset_days FROM unnest(d.reminder_days) value WHERE value BETWEEN 0 AND 365 ORDER BY value LIMIT 1;
  IF kind='overdue' THEN offset_days:=0; scheduled_for:=checked_at;
  ELSE scheduled_for:=((d.due_date AT TIME ZONE 'UTC')-make_interval(days=>offset_days)) AT TIME ZONE 'UTC'; END IF;
  FOR candidate IN SELECT represented AS user_id,'grievor'::text AS role
    UNION ALL SELECT owners[1],'assigned_officer' WHERE cardinality(owners)=1 LOOP
    IF candidate.user_id IS NULL THEN skipped:=skipped||jsonb_build_array(jsonb_build_object('role',candidate.role,'reason','RECIPIENT_NOT_LIVE')); CONTINUE; END IF;
    PERFORM set_config('ue.deadline_recipient',candidate.user_id,true);
    SELECT jsonb_build_object('id',NULL,'organization_id',org,'source_table',source_kind,'source_deadline_id',source_id,
      'recipient_user_id',candidate.user_id,'recipient_role',candidate.role,'recipient_email',lower(btrim(u.email)),
      'recipient_email_hash',encode(sha256(convert_to(lower(btrim(u.email)),'UTF8')),'hex'),
      'scheduled_for',scheduled_for,'offset_days',offset_days,'reminder_kind',kind,'timezone','UTC',
      'message_template',NULL,'message_subject',NULL,'created_at',checked_at,'status','pending') INTO snapshot
      FROM user_management.users u WHERE u.user_id=candidate.user_id;
    context:=public.ue_load_deadline_reminder(NULL::uuid,snapshot,false);
    IF context IS NULL OR context ? 'deniedReason' THEN
      skipped:=skipped||jsonb_build_array(jsonb_build_object('role',candidate.role,'reason',COALESCE(context->>'deniedReason','RECIPIENT_NOT_LIVE')));
    ELSE recipients:=recipients||jsonb_build_array(jsonb_build_object('role',candidate.role,'context',context)); END IF;
  END LOOP;
  IF cardinality(owners)<>1 THEN skipped:=skipped||jsonb_build_array(jsonb_build_object('role','assigned_officer','reason','NO_SINGLE_LIVE_OWNER')); END IF;
  ${restore}
  RETURN jsonb_build_object('organizationId',org,'recipients',recipients,'skipped',skipped);
END;
`

export const DEADLINE_REMINDER_MINT_BODY = `
DECLARE ${save}
  prior_actor text:=current_setting('app.current_user_id',true); invoker text:=current_setting('role',true);
  q record; context jsonb; token text; request_id uuid; case_id uuid; audit_receipt jsonb; issuer text:=NULLIF(current_setting('app.current_user_id',true),''); machine boolean:=false;
BEGIN
  ${clear}
  PERFORM set_config('ue.deadline_reminder',reminder_id::text,true);
  SELECT organization_id,source_table,source_deadline_id INTO q FROM public.deadline_reminders WHERE id=reminder_id;
  IF NOT FOUND THEN ${restore} RETURN NULL; END IF;
  PERFORM set_config('ue.deadline_org',q.organization_id::text,true);
  PERFORM set_config('ue.deadline_deadline',q.source_deadline_id::text,true);
  IF q.source_table='claim_deadlines' THEN SELECT claim_id INTO case_id FROM public.claim_deadlines WHERE id=q.source_deadline_id AND organization_id=q.organization_id;
  ELSIF q.source_table='grievance_deadlines' THEN SELECT grievance_id INTO case_id FROM public.grievance_deadlines WHERE id=q.source_deadline_id;
  ELSE ${restore} RETURN NULL; END IF;
  IF case_id IS NULL THEN ${restore} RETURN NULL; END IF;
  -- Runtime issuer/delegator locks come from the canonical predicate before any planning source lock.
  IF invoker='union_eyes_runtime' THEN
    IF issuer IS NULL OR user_management.auth_business_org_authorized(q.organization_id,NULL::text[]) IS NOT TRUE
      OR (public.ue_case_domain_authorized(q.organization_id,case_id,'case:transition') IS NOT TRUE
        AND public.ue_case_domain_authorized(q.organization_id,case_id,'case:assign') IS NOT TRUE)
      THEN ${restore} RETURN NULL; END IF;
  ELSIF invoker<>'union_eyes_system' THEN RAISE EXCEPTION 'DEADLINE_REMINDER_MINT_CALLER_DENIED' USING ERRCODE='42501';
  ELSIF issuer IS NOT NULL THEN ${restore} RETURN NULL; END IF;
  context:=public.ue_load_deadline_reminder(reminder_id,NULL::jsonb,false);
  IF context IS NULL OR context ? 'deniedReason' THEN ${restore} RETURN NULL; END IF;
  -- Reuse the existing canonical partition lock before any reminder/ledger write.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_logs:'||(context->>'organizationId'),0));
  SELECT id,organization_id,status,authority_capability,reminder_kind,offset_days,scheduled_for,created_at,lease_owner,lease_expires_at INTO q
    FROM public.deadline_reminders WHERE id=reminder_id;
  IF NOT FOUND OR q.authority_capability IS NOT NULL OR NOT (q.status='pending' OR
      (invoker='union_eyes_system' AND q.status='claimed' AND q.scheduled_for<=clock_timestamp() AND q.lease_owner IS NOT NULL
        AND q.lease_expires_at IS NOT NULL AND isfinite(q.lease_expires_at) AND q.lease_expires_at>clock_timestamp())) THEN ${restore} RETURN NULL; END IF;
  IF invoker='union_eyes_system' THEN
    IF issuer IS NOT NULL OR q.reminder_kind NOT IN ('upcoming','overdue')
      OR (q.reminder_kind='overdue' AND (q.offset_days<>0 OR (context->>'dueDate')::timestamptz>clock_timestamp()
        OR q.scheduled_for<(context->>'dueDate')::timestamptz OR q.scheduled_for>clock_timestamp()+interval '1 minute'
        OR q.created_at<(context->>'dueDate')::timestamptz))
      THEN ${restore} RETURN NULL; END IF;
    machine:=true; issuer:='${DEADLINE_REMINDER_MACHINE_ACTOR}';
    -- A dedicated machine attribution satisfies the existing ledger actor guard. It is never a human/session bridge.
    PERFORM set_config('app.current_user_id',issuer,true);
  END IF;
  token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
  INSERT INTO public.ue_authority_requests(organization_id,idempotency_key,operation,request_hash,actor,result)
    VALUES(q.organization_id,'deadline-reminder:'||reminder_id::text,'${DEADLINE_REMINDER_OPERATION}',encode(sha256(convert_to(token,'UTF8')),'hex'),issuer,
      jsonb_build_object('reminderId',reminder_id,'sourceHash',context->>'sourceHash','caseId',context->>'caseId',
        'recipientId',context->>'userId','issuedByKind',CASE WHEN machine AND q.reminder_kind='overdue' THEN 'deadline-overdue-machine' WHEN machine THEN 'deadline-standing-source-refresh-machine' ELSE 'authenticated-case-handler' END)) RETURNING id INTO request_id;
  UPDATE public.deadline_reminders SET authority_capability=token WHERE id=reminder_id AND authority_capability IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'DEADLINE_REMINDER_MINT_CONFLICT' USING ERRCODE='40001'; END IF;
  PERFORM set_config('app.current_user_id',COALESCE(prior_actor,''),true);
  SELECT jsonb_build_object('eventIds',jsonb_agg(e.id ORDER BY e.event_seq),'txid',txid_current()::text) INTO audit_receipt
    FROM public.ue_authority_events e WHERE e.organization_id=q.organization_id AND e.source_table='ue_authority_requests'
      AND e.source_id=request_id AND e.txid=txid_current() AND e.row_after->>'operation'='${DEADLINE_REMINDER_OPERATION}';
  IF audit_receipt->'eventIds' IS NULL OR jsonb_array_length(audit_receipt->'eventIds')<>1 THEN
    RAISE EXCEPTION 'DEADLINE_REMINDER_EVENT_REQUIRED' USING ERRCODE='42501'; END IF;
  ${restore}
  RETURN jsonb_build_object('capability',token,'context',context,'auditReceipt',audit_receipt);
END;
`

export const DEADLINE_REMINDER_CONTEXT_BODY = `
DECLARE ${save}
  q record; receipt record; context jsonb;
BEGIN
  ${clear}
  IF capability IS NULL OR capability !~ '^[a-f0-9]{64}$' THEN ${restore} RETURN NULL; END IF;
  PERFORM set_config('ue.deadline_reminder',reminder_id::text,true);
  context:=public.ue_load_deadline_reminder(reminder_id,NULL::jsonb,true);
  IF context IS NULL OR context ? 'deniedReason' THEN ${restore} RETURN context; END IF;
  -- Source/recipient locks precede the worker's reminder/lease fence and survive its provider callback.
  SELECT id,organization_id,status,authority_capability,scheduled_for,lease_owner,lease_expires_at,source_table,source_deadline_id,recipient_user_id,recipient_role,recipient_email_hash,first_dispatch_at,delivery_intent INTO q
    FROM public.deadline_reminders WHERE id=reminder_id;
  IF NOT FOUND OR q.status<>'claimed' OR q.authority_capability IS DISTINCT FROM capability OR q.scheduled_for>clock_timestamp()
    OR q.lease_owner IS NULL OR q.lease_expires_at IS NULL OR NOT isfinite(q.lease_expires_at) OR q.lease_expires_at<=clock_timestamp()
    THEN ${restore} RETURN NULL; END IF;
  SELECT organization_id,actor,result INTO receipt FROM public.ue_authority_requests
    WHERE operation='${DEADLINE_REMINDER_OPERATION}' AND idempotency_key='deadline-reminder:'||reminder_id::text
      AND organization_id=q.organization_id AND request_hash=encode(sha256(convert_to(capability,'UTF8')),'hex');
  IF NOT FOUND OR receipt.result->>'sourceHash' IS DISTINCT FROM context->>'sourceHash'
    OR receipt.result->>'caseId' IS DISTINCT FROM context->>'caseId' OR receipt.result->>'recipientId' IS DISTINCT FROM context->>'userId'
    THEN context:=NULL; END IF;
  IF context IS NOT NULL AND q.delivery_intent IS NOT NULL AND (
    q.first_dispatch_at IS NULL OR NOT isfinite(q.first_dispatch_at) OR q.first_dispatch_at>clock_timestamp()
    OR q.delivery_intent->>'purpose' IS DISTINCT FROM 'deadline_reminder_email_v1' OR q.delivery_intent->>'version' IS DISTINCT FROM '1'
    OR q.delivery_intent->>'reminderId' IS DISTINCT FROM q.id::text OR q.delivery_intent->>'organizationId' IS DISTINCT FROM q.organization_id::text
    OR q.delivery_intent->>'sourceTable' IS DISTINCT FROM q.source_table OR q.delivery_intent->>'sourceDeadlineId' IS DISTINCT FROM q.source_deadline_id::text
    OR q.delivery_intent->>'caseId' IS DISTINCT FROM context->>'caseId' OR q.delivery_intent->>'recipientUserId' IS DISTINCT FROM q.recipient_user_id
    OR q.delivery_intent->>'recipientRole' IS DISTINCT FROM q.recipient_role OR q.delivery_intent->>'recipientEmailHash' IS DISTINCT FROM q.recipient_email_hash
    OR q.delivery_intent->>'authorityCapabilityHash' IS DISTINCT FROM encode(sha256(convert_to(capability,'UTF8')),'hex')
    OR lower(btrim(q.delivery_intent->'mail'->>'to')) IS DISTINCT FROM context->>'recipientEmail'
  ) THEN context:=NULL; END IF;
  IF q.delivery_intent IS NULL AND q.first_dispatch_at IS NOT NULL THEN context:=NULL; END IF;
  ${restore}
  RETURN context;
END;
`

export const DEADLINE_REMINDER_GUARD_BODY = `
DECLARE old_binding jsonb; new_binding jsonb;
BEGIN
  IF TG_TABLE_NAME='ue_authority_requests' THEN
    IF (TG_OP<>'INSERT' AND OLD.operation='${DEADLINE_REMINDER_OPERATION}')
      OR (TG_OP<>'DELETE' AND NEW.operation='${DEADLINE_REMINDER_OPERATION}' AND (TG_OP<>'INSERT' OR current_user<>'${DEADLINE_REMINDER_OWNER}'))
      THEN RAISE EXCEPTION 'DEADLINE_CAPABILITY_RESERVED_IMMUTABLE' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='deadline_reminders' THEN
    IF TG_OP='INSERT' AND NEW.authority_capability IS NOT NULL THEN RAISE EXCEPTION 'DEADLINE_CAPABILITY_MINT_REQUIRED' USING ERRCODE='42501'; END IF;
    IF TG_OP='UPDATE' THEN
      IF NEW.authority_capability IS DISTINCT FROM OLD.authority_capability AND
        (OLD.authority_capability IS NOT NULL OR current_user<>'${DEADLINE_REMINDER_OWNER}' OR NEW.authority_capability IS NULL OR NEW.authority_capability !~ '^[a-f0-9]{64}$')
        THEN RAISE EXCEPTION 'DEADLINE_CAPABILITY_IMMUTABLE' USING ERRCODE='42501'; END IF;
      IF OLD.authority_capability IS NOT NULL AND
        (SELECT jsonb_object_agg(key,value) FROM jsonb_each(to_jsonb(NEW)) WHERE key=ANY(ARRAY['id','organization_id','source_table','source_deadline_id','recipient_user_id','recipient_role','recipient_email','recipient_email_hash','scheduled_for','offset_days','reminder_kind','timezone','message_template','message_subject','created_at']))
        IS DISTINCT FROM (SELECT jsonb_object_agg(key,value) FROM jsonb_each(to_jsonb(OLD)) WHERE key=ANY(ARRAY['id','organization_id','source_table','source_deadline_id','recipient_user_id','recipient_role','recipient_email','recipient_email_hash','scheduled_for','offset_days','reminder_kind','timezone','message_template','message_subject','created_at']))
        THEN RAISE EXCEPTION 'DEADLINE_REMINDER_INTENT_IMMUTABLE' USING ERRCODE='42501'; END IF;
    END IF;
  ELSE RAISE EXCEPTION 'DEADLINE_CAPABILITY_UNSUPPORTED_TABLE' USING ERRCODE='42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END;
`

/** Source writes use the same case-before-deadline lock hierarchy even when a row trigger is the first source caller. */
export const DEADLINE_REMINDER_SOURCE_LOCK_BODY = `
DECLARE parent_field text; old_parent text; new_parent text; old_deadline text; new_deadline text;
BEGIN
  IF TG_TABLE_NAME='claim_deadlines' THEN parent_field:='claim_id';
  ELSIF TG_TABLE_NAME='grievance_deadlines' THEN parent_field:='grievance_id';
  ELSE RAISE EXCEPTION 'DEADLINE_SOURCE_LOCK_TABLE_DENIED' USING ERRCODE='42501'; END IF;
  IF TG_OP<>'INSERT' THEN old_parent:=to_jsonb(OLD)->>parent_field; old_deadline:=to_jsonb(OLD)->>'id'; END IF;
  IF TG_OP<>'DELETE' THEN new_parent:=to_jsonb(NEW)->>parent_field; new_deadline:=to_jsonb(NEW)->>'id'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||value,0))
    FROM (SELECT DISTINCT value FROM unnest(ARRAY[old_parent,new_parent]) value WHERE value IS NOT NULL ORDER BY value) parents;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||value,0))
    FROM (SELECT DISTINCT value FROM unnest(ARRAY[old_deadline,new_deadline]) value WHERE value IS NOT NULL ORDER BY value) deadlines;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END;
`

const functions = [
  {
    name: 'ue_lock_deadline_source',
    args: '',
    signature: '',
    argumentOids: '',
    body: DEADLINE_REMINDER_SOURCE_LOCK_BODY,
    returns: 'trigger',
    owner: 'ue_v2_owner',
    definer: false,
    runtime: false,
    system: false,
  },
  {
    name: 'ue_load_deadline_reminder',
    args: 'reminder_id uuid, candidate jsonb, dispatch_lock boolean',
    signature: 'uuid,jsonb,boolean',
    argumentOids: '2950 3802 16',
    body: DEADLINE_REMINDER_LOAD_BODY,
    returns: 'jsonb',
    owner: DEADLINE_REMINDER_OWNER,
    definer: true,
    runtime: false,
    system: false,
  },
  {
    name: 'ue_deadline_recipient_candidates',
    args: 'target_org uuid, source_kind text, source_id uuid',
    signature: 'uuid,text,uuid',
    argumentOids: '2950 25 2950',
    body: DEADLINE_REMINDER_CANDIDATES_BODY,
    returns: 'jsonb',
    owner: DEADLINE_REMINDER_OWNER,
    definer: true,
    runtime: false,
    system: true,
  },
  {
    name: 'ue_issue_deadline_reminder',
    args: 'reminder_id uuid',
    signature: 'uuid',
    argumentOids: '2950',
    body: DEADLINE_REMINDER_MINT_BODY,
    returns: 'jsonb',
    owner: DEADLINE_REMINDER_OWNER,
    definer: true,
    runtime: true,
    system: true,
  },
  {
    name: 'ue_deadline_reminder_context',
    args: 'reminder_id uuid, capability text',
    signature: 'uuid,text',
    argumentOids: '2950 25',
    body: DEADLINE_REMINDER_CONTEXT_BODY,
    returns: 'jsonb',
    owner: DEADLINE_REMINDER_OWNER,
    definer: true,
    runtime: false,
    system: true,
  },
  {
    name: 'ue_guard_deadline_reminder_capability',
    args: '',
    signature: '',
    argumentOids: '',
    body: DEADLINE_REMINDER_GUARD_BODY,
    returns: 'trigger',
    owner: 'ue_v2_owner',
    definer: false,
    runtime: false,
    system: false,
  },
] as const
export const DEADLINE_REMINDER_FUNCTION_SIGNATURES = functions.map(
  (fn) => `${fn.name}(${fn.signature})`,
)

/** Additive source program. Existing copies require exact catalog admission, never blind replacement. */
export function compileDeadlineReminderAuthoritySql(): string {
  const owner = DEADLINE_REMINDER_OWNER
  const policy = (name: string, table: string, command: string, expression: string) =>
    `CREATE POLICY ${name} ON ${table} FOR ${command} TO ${owner} ${command === 'INSERT' ? 'WITH CHECK' : 'USING'} (${expression});`
  return `DO $ue_deadline$ BEGIN
    IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      AND p.proname IN (${functions.map((fn) => `'${fn.name}'`).join(',')})) THEN RAISE EXCEPTION 'Existing deadline reminder authority requires exact reconciliation'; END IF;
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
      OR has_schema_privilege('${owner}','public','CREATE') OR to_regprocedure('public.ue_case_domain_authorized(uuid,uuid,text)') IS NULL
      OR to_regprocedure('public.ue_lock_queued_mail_authority()') IS NULL THEN RAISE EXCEPTION 'Existing bounded canonical case authority is required'; END IF;
    IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_case_domain_authorized')<>1
      OR NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.ue_case_domain_authorized(uuid,uuid,text)')
        AND pg_get_userbyid(p.proowner)='${owner}' AND p.prosecdef AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog']
        AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='${createHash('sha256').update(CASE_DOMAIN_AUTHORIZED_BODY).digest('hex')}')
      OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_lock_queued_mail_authority')<>1
      OR NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.ue_lock_queued_mail_authority()')
        AND pg_get_userbyid(p.proowner)='ue_v2_owner' AND NOT p.prosecdef AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog']
        AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='${createHash('sha256').update(QUEUED_CASE_MAIL_LOCK_BODY).digest('hex')}')
      THEN RAISE EXCEPTION 'Deadline authority prerequisite source preimage differs'; END IF;
  END $ue_deadline$;
  GRANT CREATE ON SCHEMA public TO ${owner};
  GRANT SELECT(id,organization_id,source_table,source_deadline_id,recipient_user_id,recipient_role,recipient_email,recipient_email_hash,scheduled_for,offset_days,reminder_kind,timezone,message_template,message_subject,created_at,status,authority_capability,lease_owner,lease_expires_at,first_dispatch_at,delivery_intent),UPDATE(authority_capability) ON public.deadline_reminders TO ${owner};
  GRANT SELECT(id,claim_id,organization_id,deadline_type,due_date,status,superseded_at,confirmation_status,confirmed_at,confirmed_by,calculated_due_date,calculation_provenance,override_due_date,reminder_days) ON public.claim_deadlines TO ${owner};
  GRANT SELECT(id,grievance_id,deadline_type,due_date,status,superseded_at,confirmation_status,confirmed_at,confirmed_by,calculated_due_date,calculation_provenance,override_due_date,reminder_days) ON public.grievance_deadlines TO ${owner};
  GRANT SELECT(organization_id,case_kind,claim_id,grievance_id,clock_key,status) ON public.grievance_procedural_exceptions TO ${owner};
  GRANT SELECT(id,organization_id,source_table,source_id,txid,event_seq,row_after) ON public.ue_authority_events TO ${owner};
  GRANT SELECT(claim_id,organization_id,member_id,created_at,metadata) ON public.claims TO ${owner};
  GRANT SELECT(id,organization_id,represented_member_user_id,created_at,has_legal_implications,is_confidential) ON public.grievances TO ${owner};
  ${policy('ue_deadline_reader_reminder', 'public.deadline_reminders', 'SELECT', `id::text=${settings('reminder')}`)}
  ${policy('ue_deadline_mint_reminder', 'public.deadline_reminders', 'UPDATE', `id::text=${settings('reminder')} AND ${scope}`)}
  ${policy('ue_deadline_reader_claim_deadline', 'public.claim_deadlines', 'SELECT', `id::text=${settings('deadline')} AND ${scope}`)}
  ${policy('ue_deadline_reader_formal_deadline', 'public.grievance_deadlines', 'SELECT', `id::text=${settings('deadline')}`)}
  ${policy('ue_deadline_reader_claim', 'public.claims', 'SELECT', `${scope} AND claim_id::text=${settings('case')}`)}
  ${policy('ue_deadline_reader_grievance', 'public.grievances', 'SELECT', `${scope} AND (id::text=${settings('case')} OR id=(SELECT grievance_id FROM public.grievance_deadlines WHERE id::text=${settings('deadline')}))`)}
  ${policy('ue_deadline_reader_exception', 'public.grievance_procedural_exceptions', 'SELECT', `${scope} AND ((case_kind='claim' AND claim_id::text=${settings('case')} AND grievance_id IS NULL) OR (case_kind='grievance' AND grievance_id::text=${settings('case')} AND claim_id IS NULL))`)}
  ${policy('ue_deadline_reader_user', 'user_management.users', 'SELECT', `user_id=${settings('recipient')}`)}
  ${policy('ue_deadline_reader_membership', 'user_management.organization_users', 'SELECT', `${scope} AND user_id=${settings('recipient')}`)}
  ${policy('ue_deadline_reader_scope', 'public.case_authority_scopes', 'SELECT', `${scope} AND case_id::text=${settings('case')}`)}
  ${policy('ue_deadline_reader_respondents', 'public.case_respondents', 'SELECT', `${scope}`)}
  ${['ue_authority_resource_relationships', 'ue_authority_recusals'].map((table) => policy('ue_deadline_reader_principal', `public.${table}`, 'SELECT', `${scope} AND resource_type='case' AND resource_id::text=${settings('case')}`)).join('\n')}
  ${policy('ue_deadline_reader_requests', 'public.ue_authority_requests', 'SELECT', `operation='${DEADLINE_REMINDER_OPERATION}' AND idempotency_key='deadline-reminder:'||${settings('reminder')} AND ${scope}`)}
  ${policy(
    'ue_deadline_mint_requests',
    'public.ue_authority_requests',
    'INSERT',
    `operation='${DEADLINE_REMINDER_OPERATION}' AND idempotency_key='deadline-reminder:'||${settings('reminder')} AND ${scope}
    AND actor=NULLIF(current_setting('app.current_user_id',true),'') AND (user_management.auth_business_org_authorized(organization_id,NULL::text[])
      OR (actor='${DEADLINE_REMINDER_MACHINE_ACTOR}' AND current_setting('role',true)='union_eyes_system'))`,
  )}
  ${policy('ue_deadline_reader_events', 'public.ue_authority_events', 'SELECT', `${scope} AND txid=txid_current() AND source_table='ue_authority_requests' AND row_after->>'operation'='${DEADLINE_REMINDER_OPERATION}' AND row_after->>'idempotency_key'='deadline-reminder:'||${settings('reminder')}`)}
  ${policy('ue_deadline_mint_events', 'public.ue_authority_events', 'INSERT', `${scope} AND source_table='ue_authority_requests' AND row_after->>'operation'='${DEADLINE_REMINDER_OPERATION}' AND row_after->>'idempotency_key'='deadline-reminder:'||${settings('reminder')}`)}
  ${functions
    .map(
      (
        fn,
      ) => `CREATE FUNCTION public.${fn.name}(${fn.args}) RETURNS ${fn.returns} LANGUAGE plpgsql VOLATILE SECURITY ${fn.definer ? 'DEFINER' : 'INVOKER'} SET search_path=pg_catalog AS $ue_deadline$${fn.body}$ue_deadline$;
    ALTER FUNCTION public.${fn.name}(${fn.signature}) OWNER TO ${fn.owner};
    REVOKE ALL ON FUNCTION public.${fn.name}(${fn.signature}) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
    ${fn.runtime ? `GRANT EXECUTE ON FUNCTION public.${fn.name}(${fn.signature}) TO union_eyes_runtime;` : ''}
    ${fn.system ? `GRANT EXECUTE ON FUNCTION public.${fn.name}(${fn.signature}) TO union_eyes_system;` : ''}`,
    )
    .join('\n')}
  REVOKE CREATE ON SCHEMA public FROM ${owner};
  CREATE TRIGGER ue_deadline_capability_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_authority_requests FOR EACH ROW EXECUTE FUNCTION public.ue_guard_deadline_reminder_capability();
  CREATE TRIGGER ue_deadline_intent_guard BEFORE INSERT OR UPDATE ON public.deadline_reminders FOR EACH ROW EXECUTE FUNCTION public.ue_guard_deadline_reminder_capability();
  CREATE TRIGGER ue_record_deadline_capability AFTER INSERT ON public.ue_authority_requests FOR EACH ROW WHEN (NEW.operation='${DEADLINE_REMINDER_OPERATION}') EXECUTE FUNCTION public.ue_authority_record_event();
  CREATE TRIGGER ue_lock_deadline_exception_source BEFORE INSERT OR UPDATE OR DELETE ON public.grievance_procedural_exceptions FOR EACH ROW EXECUTE FUNCTION public.ue_lock_queued_mail_authority('resource','claim_id','grievance_id');
  ${['claim_deadlines', 'grievance_deadlines'].map((table) => `CREATE TRIGGER ue_lock_deadline_mail_source BEFORE INSERT OR UPDATE OR DELETE ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.ue_lock_deadline_source();`).join('\n')}`
}

export const DEADLINE_REMINDER_FUNCTION_CATALOG_QUERY = `SELECT p.oid::text,p.proname AS name,p.prosrc AS body,
  ${CASE_AUTHORITY_READER_SCHEMA_QUERY_FIELDS},pg_get_userbyid(p.proowner) AS owner,p.prosecdef AS definer,p.provolatile,p.proconfig,
  p.proargtypes::text AS args,p.prorettype::regtype::text AS returns,p.proleakproof,p.proretset,p.proisstrict,l.lanname AS language,
  has_function_privilege('public',p.oid,'EXECUTE') AS public_execute,
  has_function_privilege('union_eyes_runtime',p.oid,'EXECUTE') AS runtime_execute,
  has_function_privilege('union_eyes_system',p.oid,'EXECUTE') AS system_execute,
  NOT EXISTS(SELECT FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE
    a.grantee NOT IN(p.proowner,(SELECT oid FROM pg_roles WHERE rolname='union_eyes_runtime'),(SELECT oid FROM pg_roles WHERE rolname='union_eyes_system'))
    OR (a.is_grantable AND a.grantee<>p.proowner)) AS exact_acl
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
  WHERE n.nspname='public' AND p.proname IN (${functions.map((fn) => `'${fn.name}'`).join(',')})`

export function deadlineReminderFunctionViolations(rows: Record<string, unknown>[]): string[] {
  const violations: string[] = []
  for (const fn of functions) {
    const matches = rows.filter((row) => row.name === fn.name),
      row = matches[0]
    if (
      matches.length !== 1 ||
      !row ||
      !hasBoundedCaseAuthorityReaderSchema(row) ||
      row.body !== fn.body ||
      row.owner !== fn.owner ||
      row.definer !== fn.definer ||
      row.args !== fn.argumentOids ||
      row.returns !== fn.returns ||
      row.provolatile !== 'v' ||
      row.language !== 'plpgsql' ||
      row.proleakproof !== false ||
      row.proretset !== false ||
      row.proisstrict !== false ||
      JSON.stringify(row.proconfig) !== JSON.stringify(['search_path=pg_catalog']) ||
      row.public_execute !== false ||
      row.runtime_execute !== fn.runtime ||
      row.system_execute !== fn.system ||
      row.exact_acl !== true
    )
      violations.push('deadline reminder function authority or body differs: ' + fn.name)
  }
  if (rows.length !== functions.length) violations.push('deadline reminder function count differs')
  return violations
}
