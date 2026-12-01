import { beforeEach, describe, expect, it, vi } from 'vitest'
import { canAccessDashboardPath, getDashboardExperience } from '@/lib/dashboard/role-experience'
import { requireUser, getUserRole, normalizeRole } from '@/lib/api-auth-guard'
import ClaimsPage from './page'
import NewClaimPage from './new/page'

vi.mock('@/lib/api-auth-guard', async original => ({
  ...await original<typeof import('@/lib/api-auth-guard')>(),
  requireUser: vi.fn(), getUserRole: vi.fn(),
}))
vi.mock('next/navigation', () => ({ redirect: (path: string): never => { throw new Error('redirect:' + path) } }))
vi.mock('next-intl/server', () => ({ getTranslations: vi.fn() }))
vi.mock('@/components/claims/claims-console', () => ({ ClaimsConsole: () => null }))
vi.mock('@/components/claims/new-claim-form', () => ({ NewClaimForm: () => null }))

beforeEach(() => vi.clearAllMocks())
const select = (role: string) => {
  vi.mocked(requireUser).mockResolvedValue({ userId: 'synthetic-case-page', organizationId: 'owned-local', roles: [role] } as Awaited<ReturnType<typeof requireUser>>)
  vi.mocked(getUserRole).mockResolvedValue(normalizeRole(role))
}

describe('case list and intake use case capacity rather than dashboard seniority', () => {
  it.each(['member', 'clerk', 'admin'])('returns %s to their member case list after intake', async role => {
    select(role)
    expect((await ClaimsPage()).props.view).toBe('member')
    expect((await NewClaimPage()).props).toMatchObject({ landOnSubmittedCase: true, returnPath: '/dashboard/claims' })
  })

  it.each(['steward', 'officer', 'chief_steward', 'president', 'vice_president', 'secretary_treasurer', 'health_safety_rep', 'bargaining_committee'])(
    'offers %s the staff surface without granting access to any case', async role => {
      select(role)
      expect((await ClaimsPage()).props.view).toBe('staff')
      const page = await NewClaimPage()
      const executive = ['officer', 'president', 'vice_president', 'secretary_treasurer'].includes(role)
      expect(page.props).toMatchObject({ landOnSubmittedCase: false, returnPath: executive ? '/dashboard/claims' : '/dashboard/inbox?type=intake' })
      expect(canAccessDashboardPath(page.props.returnPath.split('?')[0], getDashboardExperience(role), false, role)).toBe(true)
      if (executive) expect(canAccessDashboardPath('/dashboard/inbox', getDashboardExperience(role), false, role)).toBe(false)
    },
  )

  it.each(['platform_lead', 'federation_staff', 'invented_officer'])('withholds both case surfaces from the unsupported %s title', async role => {
    select(role)
    await expect(ClaimsPage()).rejects.toThrow('redirect:/dashboard')
    await expect(NewClaimPage()).rejects.toThrow('redirect:/dashboard')
    expect(getUserRole).not.toHaveBeenCalled()
  })

  it('keeps the Clerk voice control consistent with the real API role normalizer', async () => {
    select('clerk')
    expect((await NewClaimPage()).props.canUseVoice).toBe(false)
    select('steward')
    expect((await NewClaimPage()).props.canUseVoice).toBe(true)
  })
})
