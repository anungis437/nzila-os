import { expect, it } from 'vitest'
import {
  compileDeadlineReminderAuthoritySql,
  DEADLINE_REMINDER_FUNCTION_SIGNATURES,
  DEADLINE_REMINDER_MINT_BODY,
  DEADLINE_REMINDER_LOAD_BODY,
  DEADLINE_REMINDER_CANDIDATES_BODY,
  DEADLINE_REMINDER_SOURCE_LOCK_BODY,
  deadlineReminderFunctionViolations,
} from './deadline-reminder-authority'
import { projectCurrentCompilerSecurity } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { compileDeadlineReminderUpgradeSql } from '../../../../tooling/scripts/lib/union-eyes-current-security-preimage'
import { parseSql } from '../../scripts/lib/sql-census/parse'
import {
  EXTERNAL_READ_OWNER,
  EXTERNAL_READ_PREREQUISITE_FUNCTIONS,
} from '../../lib/external-resource-read/source'

it('projects the actual SQL into six exact capabilities without granting raw auth tables or reader execution to application roles', async () => {
  const projection = await projectCurrentCompilerSecurity([compileDeadlineReminderAuthoritySql()])
  expect(projection.functions.map((fn) => fn.signature).sort()).toEqual(
    DEADLINE_REMINDER_FUNCTION_SIGNATURES.map((signature) => 'public.' + signature).sort(),
  )
  expect(projection.columnGrants.filter((grant) => grant.schema === 'user_management')).toEqual([])
  expect(projection.tableGrants.filter((grant) => grant.schema === 'user_management')).toEqual([])
  const context = projection.functions.find((fn) => fn.name === 'ue_deadline_reminder_context')!
  expect(context.executeAcl.map((item) => item.role).sort()).toEqual([
    'nzila_auth_org_authority_reader',
    'union_eyes_system',
  ])
  expect(
    projection.functions
      .find((fn) => fn.name === 'ue_deadline_recipient_candidates')
      ?.executeAcl.map((item) => item.role)
      .sort(),
  ).toEqual(['nzila_auth_org_authority_reader', 'union_eyes_system'])
  expect(
    projection.columnGrants.filter((grant) =>
      ['union_eyes_runtime', 'union_eyes_system'].includes(grant.role),
    ),
  ).toEqual([])
  expect(
    projection.functions
      .find((fn) => fn.name === 'ue_load_deadline_reminder')!
      .executeAcl.map((item) => item.role),
  ).toEqual(['nzila_auth_org_authority_reader'])
})

it('refuses absent, widened or overloaded function catalog evidence', () => {
  expect(deadlineReminderFunctionViolations([])).not.toEqual([])
  expect(
    deadlineReminderFunctionViolations([
      { name: 'ue_deadline_reminder_context', owner: 'union_eyes_system', public_execute: true },
    ]),
  ).not.toEqual([])
})

it('parses the fresh-skip/strict-prior-companion upgrade wrapper from source-owned auth and case compilers', async () => {
  const source = await compileDeadlineReminderUpgradeSql({ postgresMajor: 16 })
  const parsed = await parseSql(source)
  expect(parsed.ok).toBe(true)
  expect(parsed.statements).toHaveLength(1)
  const literal = /DECLARE expected jsonb:='((?:''|[^'])*)'::jsonb;/.exec(source)
  expect(literal).not.toBeNull()
  const prerequisites = JSON.parse(literal![1].replaceAll("''", "'")) as Array<{
    signature: string
    executeAcl: Array<{ role: string; grantable: boolean }>
  }>
  for (const signature of EXTERNAL_READ_PREREQUISITE_FUNCTIONS) {
    expect(prerequisites.find((fn) => fn.signature === signature)?.executeAcl).toContainEqual({
      role: EXTERNAL_READ_OWNER,
      grantable: false,
    })
  }
})

it('shares source eligibility with discovery, binds the procedural clock, and serializes both parent kinds of procedural exceptions', async () => {
  const source = compileDeadlineReminderAuthoritySql()
  expect(source).toContain('ue_load_deadline_reminder(NULL::uuid,snapshot,false)')
  expect(source).toContain('ue_load_deadline_reminder(reminder_id,NULL::jsonb,true)')
  expect(source).toContain("'deadlineType',d.deadline_type")
  expect(source).toContain(
    "NOT COALESCE(d.status IN ('pending','extended','missed'),false) OR d.superseded_at IS NOT NULL",
  )
  expect(source).toContain("e.case_kind='claim' AND e.claim_id=case_id AND e.grievance_id IS NULL")
  expect(source).toContain(
    "e.case_kind='grievance' AND e.grievance_id=case_id AND e.claim_id IS NULL",
  )
  expect(source).toContain("ue_lock_queued_mail_authority('resource','claim_id','grievance_id')")
  expect(source).toContain('e.source_id=request_id AND e.txid=txid_current()')
  const parsed = await parseSql(source)
  expect(parsed.ok).toBe(true)
  expect(
    parsed.statements.filter(
      (node) => node.CreateTrigStmt?.trigname === 'ue_lock_deadline_exception_source',
    ),
  ).toHaveLength(1)
})

it('returns bounded business denial without aborting the worker transaction, and retains real security/event failures', () => {
  expect(DEADLINE_REMINDER_MINT_BODY).not.toContain(
    "RAISE EXCEPTION 'DEADLINE_REMINDER_MINT_DENIED'",
  )
  expect(DEADLINE_REMINDER_MINT_BODY).not.toContain(
    "RAISE EXCEPTION 'DEADLINE_REMINDER_MACHINE_PURPOSE_DENIED'",
  )
  expect(DEADLINE_REMINDER_MINT_BODY).toContain(
    "RAISE EXCEPTION 'DEADLINE_REMINDER_MINT_CALLER_DENIED'",
  )
  expect(DEADLINE_REMINDER_MINT_BODY).toContain(
    "RAISE EXCEPTION 'DEADLINE_REMINDER_EVENT_REQUIRED'",
  )
  expect(DEADLINE_REMINDER_MINT_BODY).toContain(
    "IF context IS NULL OR context ? 'deniedReason' THEN",
  )
})

it('separates planning locks from dispatch and uses explicit case-before-deadline source levels', async () => {
  const body = DEADLINE_REMINDER_LOAD_BODY
  const principal = body.indexOf('ue.case-mail.principal:')
  const parent = body.indexOf("ue.case-mail.resource:'||case_id::text")
  const deadline = body.indexOf("ue.case-mail.resource:'||q.source_deadline_id::text")
  expect(body).toContain('IF dispatch_lock THEN')
  expect(principal).toBeGreaterThan(-1)
  expect(parent).toBeGreaterThan(principal)
  expect(deadline).toBeGreaterThan(parent)
  expect(DEADLINE_REMINDER_CANDIDATES_BODY).not.toContain('ue.case-mail.principal:')
  expect(
    DEADLINE_REMINDER_CANDIDATES_BODY.indexOf("ue.case-mail.resource:'||source_id::text"),
  ).toBeGreaterThan(
    DEADLINE_REMINDER_CANDIDATES_BODY.indexOf("ue.case-mail.resource:'||case_id::text"),
  )
  expect(
    DEADLINE_REMINDER_MINT_BODY.indexOf('ue_case_domain_authorized(q.organization_id,case_id'),
  ).toBeLessThan(
    DEADLINE_REMINDER_MINT_BODY.indexOf('ue_load_deadline_reminder(reminder_id,NULL::jsonb,false)'),
  )
  expect(DEADLINE_REMINDER_MINT_BODY.indexOf("hashtextextended('audit_logs:'")).toBeGreaterThan(
    DEADLINE_REMINDER_MINT_BODY.indexOf('ue_load_deadline_reminder(reminder_id,NULL::jsonb,false)'),
  )
  expect(DEADLINE_REMINDER_MINT_BODY.indexOf("hashtextextended('audit_logs:'")).toBeLessThan(
    DEADLINE_REMINDER_MINT_BODY.indexOf('INSERT INTO public.ue_authority_requests'),
  )
  expect(DEADLINE_REMINDER_SOURCE_LOCK_BODY.indexOf('old_deadline,new_deadline')).toBeGreaterThan(
    DEADLINE_REMINDER_SOURCE_LOCK_BODY.indexOf('old_parent,new_parent'),
  )
  const parsed = await parseSql(compileDeadlineReminderAuthoritySql())
  const attachments = parsed.statements.filter(
    (node) => node.CreateTrigStmt?.trigname === 'ue_lock_deadline_mail_source',
  )
  expect(attachments).toHaveLength(2)
  for (const attachment of attachments)
    expect(JSON.stringify(attachment)).toContain('ue_lock_deadline_source')
})

it('normalizes persisted-row and ephemeral candidate textual record fields across primary/formal cached PLpgSQL plans', () => {
  for (const field of [
    'source_table',
    'recipient_user_id',
    'recipient_role',
    'recipient_email',
    'recipient_email_hash',
    'reminder_kind',
    'timezone',
    'message_template',
    'message_subject',
    'status',
  ])
    expect(DEADLINE_REMINDER_LOAD_BODY).toContain(field + '::text AS ' + field)
  for (const [field, type] of Object.entries({
    id: 'uuid',
    organization_id: 'uuid',
    source_deadline_id: 'uuid',
    scheduled_for: 'timestamptz',
    offset_days: 'integer',
    created_at: 'timestamptz',
  }))
    expect(DEADLINE_REMINDER_LOAD_BODY).toContain(field + '::' + type + ' AS ' + field)
  for (const field of ['deadline_type', 'confirmation_status', 'confirmed_by']) {
    expect(
      DEADLINE_REMINDER_LOAD_BODY.match(
        new RegExp('(?<![.\\w])' + field + '::text AS ' + field, 'g'),
      ),
    ).toHaveLength(2)
    expect(
      DEADLINE_REMINDER_LOAD_BODY.match(new RegExp('gd[.]' + field + '::text AS ' + field, 'g')),
    ).toHaveLength(2)
  }
})
