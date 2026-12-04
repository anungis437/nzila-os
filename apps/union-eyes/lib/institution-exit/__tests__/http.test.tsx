import { NextRequest } from 'next/server'
/** Canonical transport port only. Real session/platform standing is a separate native proof. */
import { beforeEach, it, expect, vi } from 'vitest'
const state = vi.hoisted(() => ({
  active: false,
  platformDenied: false,
  calls: [] as unknown[],
  profile: 'canonical-account',
  org: '11111111-1111-4111-8111-111111111111',
  failure: null as unknown,
}))
vi.mock('@/lib/api/framework', async () => {
  const errors = await import('@/lib/api/errors')
  return { ...errors, withApi: (options: unknown, handler: unknown) => ({ options, handler }) }
})
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (scope: unknown, work: (tx: unknown) => Promise<unknown>) => {
    state.calls.push(scope)
    return work({})
  },
}))
vi.mock('@/lib/platform/platform-staff', () => ({
  requirePlatformStaffAuthority: async (actor: unknown, action: string) => {
    state.calls.push({ actor, action })
    if (state.platformDenied) throw Error('actual scoped platform authority refused')
  },
}))
vi.mock('@/lib/auth/canonical-context', () => ({
  withCanonicalApiContext: async (work: () => Promise<unknown>) => {
    state.active = true
    try {
      return await work()
    } finally {
      state.active = false
    }
  },
}))
vi.mock('@/lib/api-auth-guard', () => ({
  getCurrentUser: async () => {
    if (!state.active) throw Error('canonical bridge absent')
    return { id: state.profile, organizationId: state.org }
  },
}))
vi.mock('@/components/institution-exit/institution-exit-panel', () => ({
  InstitutionExitPanel: () => null,
}))
vi.mock('../service', () => {
  const call = async (_tx: unknown, actor: unknown, ...args: unknown[]) => {
    state.calls.push({ actor, args })
    if (state.failure) throw state.failure
    return { actor }
  }
  return {
    InstitutionExitError: class extends Error {},
    openInstitutionExitIn: call,
    listInstitutionExitsIn: call,
    readInstitutionExitIn: call,
    assessInstitutionExitIn: call,
    checkpointInstitutionExitIn: call,
    recordSelectedCaseReceiptIn: call,
    cancelInstitutionExitIn: call,
    observeInstitutionExitCaseIn: call,
  }
})
import {
  institutionExitHandler,
  institutionExitRoute,
  INSTITUTION_EXIT_ACTIONS,
  type InstitutionExitAction,
} from '../http'
import Page from '@/app/[locale]/dashboard/settings/institution-exit/page'
const id = '22222222-2222-4222-8222-222222222222',
  org = '11111111-1111-4111-8111-111111111111'
beforeEach(() => {
  state.calls = []
  state.platformDenied = false
  state.failure = null
  state.org = org
})
function context(action: InstitutionExitAction) {
  return {
    userId: state.profile,
    organizationId: state.org,
    request: new NextRequest(
      'http://localhost/api/institution-exit/requests' + (action === 'list' ? '' : '/' + id),
      action === 'list' || action === 'read'
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'http://localhost' },
          },
    ),
    params: { id },
    body: { operationId: id },
  }
}
it.each(INSTITUTION_EXIT_ACTIONS)(
  'passes only verified canonical context to the %s transaction',
  async (action) => {
    const response = await institutionExitHandler(action, context(action))
    expect(response.status).toBeLessThan(300)
    expect(state.calls[0]).toEqual({ organizationId: org, userId: state.profile })
    expect(state.calls[1]).toMatchObject({ actor: { organizationId: org, userId: state.profile } })
    expect(JSON.stringify(state.calls)).not.toContain('entra-provider')
  },
)
it('uses the existing required-auth canonical API wrapper with a bounded body for every action', () => {
  for (const action of INSTITUTION_EXIT_ACTIONS)
    expect(institutionExitRoute(action)).toMatchObject({
      options: { auth: { required: true }, bodyLimitBytes: 16384 },
    })
})
it('refuses cross-site/non-JSON mutation and missing identity before any DB work', async () => {
  const c = context('open')
  await expect(institutionExitHandler('open', { ...c, userId: '' })).rejects.toThrow()
  await expect(
    institutionExitHandler('open', {
      ...c,
      request: new NextRequest(c.request.url, {
        method: 'POST',
        headers: { origin: 'https://foreign.example', 'content-type': 'application/json' },
      }),
    }),
  ).rejects.toThrow()
  await expect(
    institutionExitHandler('open', {
      ...c,
      request: new NextRequest(c.request.url, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
      }),
    }),
  ).rejects.toThrow()
  expect(state.calls).toEqual([])
})
it('requires the actual action-specific platform branch before a metadata TX', async () => {
  state.org = '00000000-0000-0000-0000-000000000000'
  state.platformDenied = true
  await expect(institutionExitHandler('open', context('open'))).rejects.toThrow()
  expect(state.calls).toEqual([
    {
      actor: { userId: state.profile, organizationId: state.org },
      action: 'platform.organization.manage',
    },
  ])
})
it('returns501 on absent storage and rejects malformed pagination rather than reporting empty history', async () => {
  state.failure = { cause: { code: '42P01' } }
  const missing = await institutionExitHandler('list', context('list'))
  expect(missing.status).toBe(501)
  state.failure = null
  const c = context('list')
  await expect(
    institutionExitHandler('list', {
      ...c,
      request: new NextRequest(c.request.url + '?cursor=invalid-json'),
    }),
  ).rejects.toThrow('Invalid request cursor')
})
it('establishes canonical identity before the server page and does not substitute a provider subject', async () => {
  const page = await Page({ params: Promise.resolve({ locale: 'fr' }) })
  expect(page.props.identity).toEqual({ organizationId: org, userId: state.profile })
  expect(page.props.locale).toBe('fr')
  expect(state.active).toBe(false)
})
