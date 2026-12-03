import { beforeEach, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
const m = vi.hoisted(() => ({ role: 'admin', requireUser: vi.fn(), floor: vi.fn() }))
vi.mock('@/lib/api-auth-guard', () => ({ requireUser: m.requireUser, hasMinRole: m.floor }))
vi.mock('next/navigation', () => ({
  redirect: () => {
    throw new Error('redirect')
  },
}))
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }))
vi.mock('@/components/bargaining/NegotiationDashboard', () => ({
  NegotiationDashboard: () => null,
}))
vi.mock('@/components/bargaining/agreement-source-console', () => ({
  AgreementSourceConsole: () => null,
}))
vi.mock('@/components/procedure/rule-administration-console', () => ({
  RuleAdministrationConsole: () => null,
}))
vi.mock('@/components/ui/skeleton', () => ({ Skeleton: () => null }))
import Page from './page'
import { RuleAdministrationConsole } from '@/components/procedure/rule-administration-console'
import {
  PROCEDURAL_RULES_READ_MIN_ROLE,
  PROCEDURAL_RULES_DRAFT_MIN_ROLE,
  PROCEDURAL_RULES_ADOPT_MIN_ROLE,
} from '@/lib/procedural-rules/route-support'
beforeEach(() => {
  vi.clearAllMocks()
  m.requireUser.mockResolvedValue({ userId: 'actual-canonical-user', organizationId: 'bound-org' })
  m.floor.mockImplementation(
    async (role: string) =>
      role === 'bargaining_committee' ||
      role === PROCEDURAL_RULES_READ_MIN_ROLE ||
      m.role === 'admin' ||
      (m.role === 'officer' && role === PROCEDURAL_RULES_DRAFT_MIN_ROLE),
  )
})
it.each(['steward', 'officer', 'admin'])(
  'mounts procedure administration with the real actor/org and shared floors for %s',
  async (role) => {
    m.role = role
    const page = Page() as ReactElement<{ children: ReactElement }>
    const content = await (
      page.props.children.type as () => Promise<ReactElement<{ children: ReactElement[] }>>
    )()
    const console = content.props.children.find(
      (child) => child && child.type === RuleAdministrationConsole,
    )!
    expect(console.props).toMatchObject({
      organizationId: 'bound-org',
      userId: 'actual-canonical-user',
      canDraft: role !== 'steward',
      canAdopt: role === 'admin',
    })
    for (const floor of [
      PROCEDURAL_RULES_READ_MIN_ROLE,
      PROCEDURAL_RULES_DRAFT_MIN_ROLE,
      PROCEDURAL_RULES_ADOPT_MIN_ROLE,
    ])
      expect(m.floor).toHaveBeenCalledWith(floor)
  },
)
it('does not mount a client workspace without an authoritative organization', async () => {
  m.requireUser.mockResolvedValue({ userId: 'actual-canonical-user', organizationId: null })
  const page = Page() as ReactElement<{ children: ReactElement }>
  await expect((page.props.children.type as () => Promise<unknown>)()).rejects.toThrow('redirect')
})
