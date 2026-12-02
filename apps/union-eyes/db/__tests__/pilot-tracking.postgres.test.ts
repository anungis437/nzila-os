/** Real caller-owned telemetry transactions; no ambient or system write and no concurrency uniqueness claim. */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
vi.mock('@/db', async () => ({ db: (await import('./native-route-harness')).ambientDb }))
vi.mock('@/lib/db/with-rls-context', async () => (await import('./native-route-harness')).rlsContextModule)
const { harness, RUNTIME_ROLE } = await import('./native-route-harness')
const tracking = await import('@/lib/services/pilot-tracking')
const URL = process.env.UE_AUTHORITY_COMBINED_URL

describe.skipIf(!URL)('pilot tracking on the current canonical native database', () => {
  const organizationId = randomUUID(), foreign = randomUUID(), userId = `pilot-${randomUUID()}`
  let admin: pg.Client
  const asCaller = <T,>(work: () => Promise<T>) => harness.asCanonicalRequest(userId, organizationId, work)
  const events = async (sessionId: string) => (await admin.query('SELECT event_type,user_id,organization_id::text FROM pilot_events WHERE session_id=$1 ORDER BY event_type', [sessionId])).rows
  beforeAll(async () => {
    admin = await harness.start(URL!)
    for (const id of [organizationId, foreign]) await admin.query(`INSERT INTO organizations
      (id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
      VALUES($1::uuid,'Pilot context',$1::text,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`, [id])
    await harness.setRole(userId, organizationId, 'member')
  })
  afterAll(async () => { await admin?.end(); await harness.stop() })
  it('persists a default event under the authenticated member and organization', async () => {
    const sessionId = randomUUID()
    await asCaller(() => tracking.trackPilotEvent({ userId, organizationId, sessionId, eventType: 'feature_used' }))
    expect(await events(sessionId)).toEqual([{ event_type: 'feature_used', user_id: userId, organization_id: organizationId }])
    expect(await asCaller(() => tracking.hasUserEvent(userId, organizationId, 'feature_used'))).toBe(true)
    expect(await asCaller(() => tracking.getUserEventCount(userId, organizationId, 'feature_used'))).toBe(1)
  })
  it('reads its prior case event before emitting a first-case event again', async () => {
    const sessionId = randomUUID()
    await asCaller(() => tracking.trackCaseCreated(userId, organizationId, sessionId, randomUUID()))
    await asCaller(() => tracking.trackCaseCreated(userId, organizationId, sessionId, randomUUID()))
    expect((await events(sessionId)).map(row => row.event_type)).toEqual(['case_created', 'case_created', 'first_case_created'])
  })
  it('reads its prior update event before emitting a first-update event again', async () => {
    const sessionId = randomUUID()
    await asCaller(() => tracking.trackUpdateAdded(userId, organizationId, sessionId, randomUUID()))
    await asCaller(() => tracking.trackUpdateAdded(userId, organizationId, sessionId, randomUUID()))
    expect((await events(sessionId)).map(row => row.event_type)).toEqual(['first_update_added', 'update_added', 'update_added'])
  })
  it('keeps an explicit caller transaction atomic when its later work fails', async () => {
    const sessionId = randomUUID()
    await expect(harness.tenant(RUNTIME_ROLE, organizationId, userId, async tx => {
      await tracking.trackCaseCreated(userId, organizationId, sessionId, randomUUID(), tx)
      throw new Error('owned synthetic rollback')
    })).rejects.toThrow('owned synthetic rollback')
    expect(await events(sessionId)).toEqual([])
  })
  it('refuses an event naming another tenant and leaves it unwritten', async () => {
    const sessionId = randomUUID()
    await expect(asCaller(() => tracking.trackPilotEvent({ userId, organizationId: foreign, sessionId, eventType: 'feature_used' }))).rejects.toThrow()
    expect(await events(sessionId)).toEqual([])
  })
  it('refuses an event naming an unauthenticated principal and leaves it unwritten', async () => {
    const sessionId = randomUUID()
    await expect(asCaller(() => tracking.trackPilotEvent({ userId: 'forged-principal', organizationId, sessionId, eventType: 'feature_used' }))).rejects.toThrow()
    await expect(harness.tenant(RUNTIME_ROLE, organizationId, userId, tx => tracking.trackPilotEvent({ userId: 'forged-principal', organizationId, sessionId, eventType: 'feature_used' }, tx))).rejects.toThrow()
    expect(await events(sessionId)).toEqual([])
  })
})
