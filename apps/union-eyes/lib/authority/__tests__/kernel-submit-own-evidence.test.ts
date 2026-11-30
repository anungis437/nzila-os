import { describe, expect, it } from 'vitest'
import { decide } from '../kernel'
import { CASE_ID, NOW, U, caseFacts, facts, mandate, recusal, ref, relationship, request } from './fixtures'
const own = (userId = U.member) => request(userId, 'case:submit_own_evidence', ref('case', CASE_ID))
const creator = (over = {}) => relationship({ principalUserId: U.member, relation: 'creator', origin: 'derived', grantedBy: null, ...over })
const primary = (over = {}) => caseFacts({ primarySubmissionOpen: true, ...over })
describe('new subject evidence submission is separate from case-file editing', () => {
  it('allows only a live derived own source with active canonical member eligibility and an open primary fact', () => {
    const source = facts(U.member, ['member'], { relationships: [creator()] })
    expect(decide(own(), source, primary(), NOW)).toMatchObject({ effect: 'allow', scope: { visibility: 'member_visible' } })
    for (const action of ['case:upload_evidence', 'case:modify_document', 'case:read_internal'] as const)
      expect(decide(request(U.member, action, ref('case', CASE_ID)), source, primary(), NOW).effect).toBe('deny')
  })
  it.each([undefined, false])('refuses missing/closed/formalized primary evidence %s', value => {
    expect(decide(own(), facts(U.member, ['member'], { relationships: [creator()] }), primary({ primarySubmissionOpen: value }), NOW).effect).toBe('deny')
  })
  it('refuses explicit forged subjects, unrelated members, staff assignments and mandates', () => {
    for (const relation of [creator({ origin: 'explicit' }), creator({ principalUserId: U.steward }), creator({ relation: 'assignee', origin: 'explicit' })])
      expect(decide(own(), facts(U.member, ['member'], { relationships: [relation] }), primary(), NOW).effect).toBe('deny')
    const chief = facts(U.chief, ['member', 'chief_steward'], { mandates: [mandate({ powers: ['submit_own_evidence'] })] })
    expect(decide(own(U.chief), chief, primary(), NOW).effect).toBe('deny')
  })
  it('never treats a delegated personal request as subject-authored submission authority', () => {
    const delegated = { ...own(), delegationId: '00000000-0000-4000-8000-000000000950' };
    expect(decide(delegated, facts(U.member, ['member'], { relationships: [creator()] }), primary(), NOW).effect).toBe('deny');
  })
  it('honors canonical membership, recusal, adversity, counsel control and source revocation', () => {
    const active = () => facts(U.member, ['member'], { relationships: [creator()] })
    const inactive = active(); inactive.memberships[0].status = 'inactive'
    expect(decide(own(), inactive, primary(), NOW).effect).toBe('deny')
    expect(decide(own(), facts(U.member, ['member'], { relationships: [creator()], recusals: [recusal({ principalUserId: U.member })] }), primary(), NOW).effect).toBe('deny')
    expect(decide(own(), active(), primary({ adverseUserIds: [U.member] }), NOW).effect).toBe('deny')
    expect(decide(own(), active(), primary({ counselControlled: true }), NOW).effect).toBe('deny')
    expect(decide(own(), facts(U.member, ['member'], { relationships: [creator({ status: 'revoked' })] }), primary(), NOW).effect).toBe('deny')
  })
})
