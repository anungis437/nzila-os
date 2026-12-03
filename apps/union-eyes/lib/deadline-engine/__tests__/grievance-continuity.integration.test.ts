/** Module continuity: real scheduler + typed source/identity/owner resolver over controlled store ports.
 * Current canonical relationship snapshots replace the obsolete unionRepId projection. Auth/contact,
 * audit and capability issuance are explicit component seams; this is not native RLS or delivery proof. */
import {createHash,randomUUID} from 'node:crypto'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {PgDialect} from 'drizzle-orm/pg-core'
import type {SQL} from 'drizzle-orm'
const h=vi.hoisted(()=>({execute:vi.fn(),directory:vi.fn(),auth:vi.fn(),lookup:vi.fn(),memberships:vi.fn(),audit:vi.fn(),issue:vi.fn()}))
vi.mock('@/db',()=>({db:{execute:h.execute,select:()=>({from:()=>({where:()=>({limit:h.directory})})}),transaction:async(fn:(tx:unknown)=>Promise<unknown>)=>fn({execute:h.execute,select:()=>({from:()=>({where:()=>({limit:h.directory})})})})}}))
vi.mock('@/lib/authority/store/active-membership-source',()=>({activeMembershipSource:h.memberships}))
vi.mock('@nzila/platform-auth/auth-execution',()=>({withAuthContext:h.lookup,authDb:{select:()=>({from:()=>({where:()=>({limit:h.auth})})})}}))
vi.mock('@nzila/db/schema',()=>({authUsers:{userId:{},email:{},locale:{},isActive:{},lifecycleState:{},accountLockedUntil:{}}}))
vi.mock('../recipient-authority',async()=>({...await vi.importActual<typeof import('../recipient-authority')>('../recipient-authority'),issueDeadlineReminderCapability:h.issue}))
vi.mock('../audit',()=>({writeDeadlineAuditEvent:h.audit}))
vi.mock('../organization-time-zone',()=>({loadOrganizationTimeZone:async()=>({timeZone:'America/Toronto',source:'default'})}))
vi.mock('@/lib/logger',()=>({logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn(),debug:vi.fn()}}))
import {scheduleGrievanceDeadlineReminders} from '../reminder-scheduler'
const ORG='00000000-0000-0000-0000-000000000010',GRIEV='00000000-0000-0000-0000-000000000020',DL='00000000-0000-0000-0000-000000000030'
const NOW=new Date('2026-08-01T12:00:00.000Z'),DUE=new Date('2026-08-15T12:00:00.000Z'),dialect=new PgDialect()
const email=(user:string)=>`${user.toLowerCase()}@example.test`
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
let owners:string[],rows:Array<{id:string;recipient_role:string;recipient_email_hash:string;recipient_user_id:string;scheduled_for:string;offset_days:number;status:string}>,directoryIndex:number,authIndex:number
const identity={consistent:true,principalUserId:'represented-member',knownCanonicalUserId:'represented-member',basis:'explicit_canonical',currentCanonicalStanding:true,reason:null,identityLineageSha256:null}
const input=()=>({sourceDeadlineId:DL,grievanceId:GRIEV,sourceTable:'grievance_deadlines' as const,organizationId:ORG,dueDate:DUE,reminderOffsetsInDays:[7],actor:{type:'user' as const,id:'canonical-assign-route'}})
beforeEach(()=>{
 vi.resetAllMocks();vi.useFakeTimers();vi.setSystemTime(NOW);owners=['officer-A'];rows=[];directoryIndex=0;authIndex=0
 h.lookup.mockImplementation(async(_context,fn)=>fn())
 h.memberships.mockImplementation(async(_exec,organizationId,users:string[])=>users.map(userId=>({userId,organizationId,status:'active',capacities:userId==='represented-member'?['member']:['member','officer']})))
 h.directory.mockImplementation(async()=>[{email:email(['represented-member',...owners][directoryIndex++])}])
 h.auth.mockImplementation(async()=>{const userId=['represented-member',...owners][authIndex++];return [{userId,email:email(userId),locale:'en-CA'}]})
 h.issue.mockResolvedValue('c'.repeat(64))
 h.execute.mockImplementation(async(query:SQL)=>{
  const {sql,params}=dialect.sqlToQuery(query)
  if(sql.includes('FROM grievances JOIN grievance_deadlines')){
   expect(params).toEqual(expect.arrayContaining([GRIEV,DL,ORG]));return [{claim_id:GRIEV,organization_id:ORG,member_id:'untrusted-legacy-projection'}]
  }
  if(sql.includes('ue_case_represented_identity_v1')){expect(params).toEqual([ORG,GRIEV]);return [{identity}]}
  if(sql.includes('SELECT DISTINCT principal_user_id')){
   expect(params).toEqual(expect.arrayContaining([ORG,GRIEV]));expect(sql).toContain('expires_at>now()');expect(sql).toContain('revoked_at IS NULL');expect(sql).toContain('ue_authority_recusals')
   return owners.map(principal_user_id=>({principal_user_id}))
  }
  if(sql.includes('pg_advisory_xact_lock'))return []
  if(sql.includes('first_dispatch_at IS NOT NULL'))return [] // No frozen provider envelope exists in this module fixture.
  if(/update deadline_reminders/i.test(sql)){
   expect(params).toEqual(expect.arrayContaining([DL,ORG,'grievance_deadlines']))
   const cancelled=rows.filter(row=>row.status==='pending');for(const row of cancelled)row.status='cancelled';return cancelled.map(row=>({id:row.id}))
  }
  if(/insert into deadline_reminders/i.test(sql)){
   expect(params.slice(0,3)).toEqual(['grievance_deadlines',DL,ORG])
   const row={id:randomUUID(),recipient_user_id:String(params[7]),recipient_role:String(params[8]),recipient_email_hash:String(params[10]),scheduled_for:String(params[4]),offset_days:Number(params[3]),status:'pending'}
   rows.push(row);return [row]
  }
  throw Error('Unexpected continuity store statement: '+sql)
 })
})
afterEach(()=>vi.useRealTimers())
describe('UE_DEADLINE_CONTINUITY — current canonical relationship transition',()=>{
 it('re-resolves a changed canonical owner, cancels the outgoing snapshot and schedules the actual successor',async()=>{
  const first=await scheduleGrievanceDeadlineReminders(input())
  expect(first.scheduled.map(row=>row.recipientRole).sort()).toEqual(['assigned_officer','grievor'])
  const outgoing=first.scheduled.find(row=>row.recipientRole==='assigned_officer')!
  expect(outgoing.recipientEmailHash).toBe(hash(email('officer-A')))
  owners=['officer-B'];directoryIndex=0;authIndex=0
  const second=await scheduleGrievanceDeadlineReminders(input())
  expect(second.cancelledForReschedule.sort()).toEqual(first.scheduled.map(row=>row.id).sort())
  expect(rows.find(row=>row.id===outgoing.id)?.status).toBe('cancelled')
  const successor=second.scheduled.find(row=>row.recipientRole==='assigned_officer')!
  expect(successor.recipientEmailHash).toBe(hash(email('officer-B')));expect(successor.recipientEmailHash).not.toBe(outgoing.recipientEmailHash)
  expect(second.scheduled.find(row=>row.recipientRole==='grievor')?.recipientEmailHash).toBe(hash(email('represented-member')))
  expect(h.lookup).toHaveBeenCalledWith({phase:'lookup',selector:{kind:'email',email:email('officer-B')}},expect.any(Function))
  expect(h.issue).toHaveBeenCalledTimes(4);for(const [tx,receipt] of h.issue.mock.calls){expect(tx).toMatchObject({execute:h.execute});expect(rows.some(row=>row.id===receipt.reminderId)).toBe(true)}
  expect(h.audit.mock.calls.map(([entry])=>entry.eventType)).toContain('deadline.rescheduled')
  expect(h.audit.mock.calls.filter(([entry])=>entry.eventType==='reminder.cancelled_reschedule')).toHaveLength(2)
 })
 it('does not select one of multiple live owners or preserve the outgoing handler snapshot',async()=>{
  const first=await scheduleGrievanceDeadlineReminders(input());owners=['officer-A','officer-B'];directoryIndex=0;authIndex=0
  const second=await scheduleGrievanceDeadlineReminders(input())
  expect(second.scheduled.map(row=>row.recipientRole)).toEqual(['grievor'])
  expect(second.skipped).toContainEqual({role:'assigned_officer',reason:'No single live canonical case owner'})
  expect(second.cancelledForReschedule.sort()).toEqual(first.scheduled.map(row=>row.id).sort())
 })
 it('rejects a missing typed deadline-parent source before contacts or reminder mutation',async()=>{
  h.execute.mockResolvedValueOnce([])
  await expect(scheduleGrievanceDeadlineReminders(input())).rejects.toThrow('does not belong')
  expect(h.directory).not.toHaveBeenCalled();expect(h.lookup).not.toHaveBeenCalled();expect(h.issue).not.toHaveBeenCalled();expect(h.audit).not.toHaveBeenCalled();expect(rows).toEqual([])
 })
})
