import {beforeEach,describe,expect,it,vi} from 'vitest'
const h=vi.hoisted(()=>({execute:vi.fn(),audit:vi.fn(),sweep:vi.fn(),submit:vi.fn(),system:vi.fn()}))
vi.mock('@/lib/db/with-rls-context',()=>({withSystemContext:h.system}))
vi.mock('../audit',()=>({writeDeadlineAuditEvent:h.audit}))
vi.mock('../assignment-sync',()=>({sweepPendingAssignmentConvergence:h.sweep}))
vi.mock('../recipient-authority',()=>({issueDeadlineReminderCapability:vi.fn(),readDeadlineReminderContext:vi.fn()}))
vi.mock('../email-adapter',()=>({buildDeadlineMail:vi.fn(),submitDeadlineIntent:h.submit}))
import {runDeadlineReminderWorker} from '../reminder-worker'
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv('EVIDENCE_SEAL_KEY','controlled-deadline-worker-unit-secret-000000');h.execute.mockResolvedValue([]);h.system.mockImplementation(async fn=>fn({execute:h.execute}));h.sweep.mockResolvedValue({examined:0,converged:0,stillPending:0})})
/** State, authority, crash recovery and source behavior execute on restricted native PostgreSQL in
 * db/__tests__/case-procedure-sources.postgres.test.ts; these checks cover the orchestration boundary. */
describe('deadline worker transaction orchestration',()=>{
  it('keeps periodic assignment convergence and empty queue claim in distinct system transactions',async()=>{
    const result=await runDeadlineReminderWorker({workerInstance:'fixture-worker'})
    expect(h.sweep).toHaveBeenCalledWith({type:'worker',id:'fixture-worker'},{maxTasks:25})
    expect(h.system).toHaveBeenCalledTimes(2);expect(h.submit).not.toHaveBeenCalled()
    expect(result).toMatchObject({examined:0,claimed:0,sent:0,transientFailures:0,permanentFailures:0,deadLettered:0,leasesRecovered:0,workerInstance:'fixture-worker'})
  })
  it('stops before claim or provider I/O when the convergence store is unavailable',async()=>{
    h.sweep.mockRejectedValue(new Error('controlled source-store outage'))
    await expect(runDeadlineReminderWorker()).rejects.toThrow('source-store outage');expect(h.execute).not.toHaveBeenCalled();expect(h.submit).not.toHaveBeenCalled()
  })
  it('refuses provider I/O when a mandatory recovery audit cannot persist',async()=>{
    h.execute.mockResolvedValueOnce([{organization_id:'controlled-org'}]).mockResolvedValueOnce([]).mockResolvedValueOnce([{id:'controlled-expired-lease',organization_id:'controlled-org',source_table:'claim_deadlines',source_deadline_id:'controlled-source'}]);h.audit.mockRejectedValue(new Error('controlled audit failure'))
    await expect(runDeadlineReminderWorker()).rejects.toThrow('audit failure');expect(h.execute).toHaveBeenCalledTimes(3);expect(h.submit).not.toHaveBeenCalled()
  })
  it('requires the real server sealing secret before opening queue transactions',async()=>{
    vi.stubEnv('EVIDENCE_SEAL_KEY','');await expect(runDeadlineReminderWorker()).rejects.toThrow('signing is not configured');expect(h.system).not.toHaveBeenCalled()
  })
})
