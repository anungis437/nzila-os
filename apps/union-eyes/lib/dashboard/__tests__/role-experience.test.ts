import { describe, expect, it } from 'vitest';
import { UserRole, TENANT_LOCAL_ROLES } from '../../auth/roles';

import {
  canAccessDashboardPath,
  getAllowedPrefixesByExperience,
  getDashboardExperience,
  getDualNavHomes,
  getNavigationForExperience,
  getRoleLandingPath,
  getVisibleNavigationForExperience,
} from '../role-experience';

describe('lib/dashboard/role-experience', () => {
  describe('getDashboardExperience', () => {
    it('maps roles to experiences with member default', () => {
      expect(getDashboardExperience('system_admin')).toBe('admin');
      expect(getDashboardExperience('officer')).toBe('executive');
      expect(getDashboardExperience('clc_executive')).toBe('governance');
      expect(getDashboardExperience('president')).toBe('executive');
      expect(getDashboardExperience('steward')).toBe('staff');
      expect(getDashboardExperience(undefined)).toBe('member');
      expect(getDashboardExperience('unknown')).toBe('member');
    });
  });

  it('keeps individual matters reachable and limits the grievance collection to staff', () => {
    const detail = '/dashboard/grievances/33333333-3333-4333-8333-333333333333';
    for (const experience of ['member', 'staff', 'executive', 'governance', 'admin'] as const) {
      for (const pilot of [false, true]) {
        expect(canAccessDashboardPath(detail, experience, pilot)).toBe(true);
        expect(canAccessDashboardPath('/dashboard/grievances', experience, pilot)).toBe(experience === 'staff');
        for (const path of ['/dashboard/grievances/new', detail + '/assign', '/dashboard/grievances/not-a-case']) {
          expect(canAccessDashboardPath(path, experience, pilot)).toBe(false);
        }
      }
    }
  });

  describe('getRoleLandingPath', () => {
    it('routes by experience', () => {
      expect(getRoleLandingPath('member')).toBe('/dashboard');
      expect(getRoleLandingPath('steward')).toBe('/dashboard/workbench');
      expect(getRoleLandingPath('president')).toBe('/dashboard/executive');
      expect(getRoleLandingPath('officer')).toBe('/dashboard/executive');
      expect(getRoleLandingPath('clc_executive')).toBe('/dashboard/governance');
      expect(getRoleLandingPath('system_admin')).toBe('/dashboard/admin/organizations');
    });
  });

  describe('getNavigationForExperience', () => {
    it('returns role-specific nav', () => {
      expect(getNavigationForExperience('member').length).toBeGreaterThan(0);
      expect(getNavigationForExperience('staff').some((i) => i.group === 'Operations')).toBe(true);
      expect(getNavigationForExperience('executive').length).toBeGreaterThan(0);
      expect(getNavigationForExperience('governance').length).toBeGreaterThan(0);
      expect(getNavigationForExperience('admin').length).toBeGreaterThan(0);
    });
  });

  describe('canAccessDashboardPath', () => {
    it.each(Object.values(UserRole))('keeps exact incident intake reachable for %s without opening clinical routes', role => {
      const experience = getDashboardExperience(role);
      for (const pilot of [false, true]) {
        expect(canAccessDashboardPath('/dashboard/health-safety/incidents/new', experience, pilot, role)).toBe(true);
        for (const path of ['/dashboard/health-safety', '/dashboard/health-safety/incidents', '/dashboard/health-safety/incidents/new/manage', '/dashboard/health-safety/incidents/11111111-1111-4111-8111-111111111111', '/dashboard/health-safety/hazards/new']) {
          expect(canAccessDashboardPath(path, experience, pilot, role), path).toBe(false);
        }
      }
    });

    it('admits exact case links without admitting staff to the member case collection or creation routes', () => {
      const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
      for (const experience of ['member', 'staff', 'executive', 'governance', 'admin'] as const) {
        for (const pilot of [false, true]) {
          expect(canAccessDashboardPath(`/dashboard/claims/${id}`, experience, pilot)).toBe(true);
          expect(canAccessDashboardPath(`/dashboard/grievances/${id}`, experience, pilot)).toBe(true);
        }
      }
      // Page admission never creates a relationship. The case API still decides disclosure.
      for (const path of ['/dashboard/claims', '/dashboard/claims/new', '/dashboard/claims/not-a-uuid', `/dashboard/claims/${id}/manage`]) {
        expect(canAccessDashboardPath(path, 'staff', false), path).toBe(false);
      }
    });
    it('exposes the prefix map', () => {
      expect(getAllowedPrefixesByExperience().member).toContain('/dashboard');
    });
    it('allows in-scope paths and blocks out-of-scope ones', () => {
      expect(canAccessDashboardPath('/dashboard', 'member', false)).toBe(true);
      expect(canAccessDashboardPath('/dashboard/inbox', 'member', false)).toBe(false);
      expect(canAccessDashboardPath('/dashboard/claims', 'member', false)).toBe(true);
      expect(canAccessDashboardPath('/dashboard/workspace', 'member', false)).toBe(false);
      expect(canAccessDashboardPath('/dashboard/security', 'member', false)).toBe(false);
    });
    it('keeps the existing CBA Intelligence page reachable by eligible roles without advertising it as a new primary destination', () => {
      const route = '/dashboard/cba-intelligence';
      expect(canAccessDashboardPath(route, 'member', false)).toBe(false);
      for (const experience of ['staff', 'executive', 'governance', 'admin'] as const) {
        expect(canAccessDashboardPath(route, experience, false), experience).toBe(true);
        expect(getNavigationForExperience(experience).some((item) => item.href === route), experience).toBe(false);
      }
      // Navigating to the page never grants dataset access: the server role guard
      // and commercial_reporting entitlement on its APIs remain in force.
    });

    it('blocks excluded surfaces in pilot mode', () => {
      expect(canAccessDashboardPath('/dashboard/executive-operating-intelligence', 'executive', false)).toBe(true);
      expect(canAccessDashboardPath('/dashboard/executive-operating-intelligence', 'executive', true)).toBe(false);
    });
  });

  describe('getVisibleNavigationForExperience', () => {
    it.each(Object.values(UserRole))('admits %s to exact local case surfaces only, across both pilot modes', role => {
      const expected = (TENANT_LOCAL_ROLES as readonly string[]).includes(role);
      for (const pilot of [false, true]) {
        for (const path of ['/dashboard/claims', '/dashboard/claims/new', '/dashboard/claims/workaid']) {
          expect(canAccessDashboardPath(path, getDashboardExperience(role), pilot, role), path).toBe(expected);
        }
      }
      for (const experience of ['staff', 'admin', 'executive'] as const) {
        expect(canAccessDashboardPath('/dashboard/claims/not-a-uuid', experience, false, role)).toBe(false);
        expect(canAccessDashboardPath('/dashboard/claims/33333333-3333-4333-8333-333333333333/manage', experience, false, role)).toBe(false);
      }
    });
    it('does not advertise Operations Continuity (pilot-excluded) to executives in or out of pilot mode', () => {
      for (const pilot of [false, true]) {
        const nav = getVisibleNavigationForExperience('executive', pilot);
        expect(nav.some((i) => i.href === '/dashboard/executive-operating-intelligence')).toBe(false);
      }
    });

    it('does not over-filter the frozen executive navigation in pilot mode', () => {
      const fullNav = getNavigationForExperience('executive');
      const pilotNav = getVisibleNavigationForExperience('executive', true);
      expect(pilotNav).toEqual(fullNav);
    });

    it('leaves member and staff navigation unchanged outside pilot mode', () => {
      for (const experience of ['member', 'staff'] as const) {
        expect(getVisibleNavigationForExperience(experience, false)).toEqual(
          getNavigationForExperience(experience),
        );
      }
    });

    it('leaves member and staff navigation unchanged in pilot mode', () => {
      for (const experience of ['member', 'staff'] as const) {
        expect(getVisibleNavigationForExperience(experience, true)).toEqual(
          getNavigationForExperience(experience),
        );
      }
    });

    it('does not advertise the legislative brief export, in or out of pilot mode: it is retired and its page says so', () => {
      const fullNav = getVisibleNavigationForExperience('admin', false, 'admin');
      const pilotNav = getVisibleNavigationForExperience('admin', true);
      for (const nav of [fullNav, pilotNav]) {
        expect(nav.some((i) => i.href.startsWith('/dashboard/movement-insights'))).toBe(false);
        expect(nav.some((i) => i.label === 'Exports')).toBe(false);
      }
      expect(pilotNav.length).toBe(fullNav.length);
    });

    it('does not advertise platform operations to an ordinary organization admin', () => {
      const nav = getVisibleNavigationForExperience('admin', false, 'admin');
      for (const path of ['/dashboard/security', '/dashboard/integrations', '/dashboard/operations']) {
        expect(nav.some(item => item.href === path)).toBe(false);
      }
      expect(nav.some(item => item.href === '/dashboard/audits')).toBe(true);
      expect(nav.some(item => item.href === '/dashboard/admin/members')).toBe(true);
      expect(getVisibleNavigationForExperience('admin', false, 'platform_lead')).toEqual(getNavigationForExperience('admin'));
    });

    it('keeps the administrator-only audit destination out of the officer menu', () => {
      expect(getVisibleNavigationForExperience('governance', false, 'officer').some(item => item.href === '/dashboard/audits')).toBe(false);
      expect(getVisibleNavigationForExperience('governance', false, 'national_officer').some(item => item.href === '/dashboard/audits')).toBe(true);
    });

    it('routes staff priorities to the priorities console and omits member support operations', () => {
      const priorities = getVisibleNavigationForExperience('staff', false, 'steward').find(item => item.label === 'Tasks & Deadlines');
      expect(priorities?.href).toBe('/dashboard/priorities');
      expect(canAccessDashboardPath(priorities!.href, 'staff', false)).toBe(true);
      expect(getVisibleNavigationForExperience('member', false, 'member').some(item => item.href === '/dashboard/support')).toBe(false);
    });

    it('offers exactly the seven Representative 2.2 destinations plus account settings to a steward', () => {
      const nav = getVisibleNavigationForExperience('staff', false, 'steward');
      expect(nav.filter(item => item.group !== 'Settings').map(item => item.label)).toEqual([
        'Today', 'Representation', 'Members & Workplaces', 'Communications',
        'Documents & Evidence', 'Tasks & Deadlines', 'Knowledge & Guidance',
      ]);
      expect(nav.filter(item => item.group === 'Settings').map(item => item.label)).toEqual(['Profile & Settings']);
      for (const item of nav) expect(canAccessDashboardPath(item.href.split('?')[0], 'staff', false)).toBe(true);
    });

    it('does not advertise the knowledge destination to staff roles below steward', () => {
      for (const role of ['bargaining_committee', 'health_safety_rep']) {
        expect(getVisibleNavigationForExperience('staff', false, role).some(item => item.href === '/dashboard/clause-library')).toBe(false);
      }
    });

    it('offers a staff role below steward only the destinations whose pages let it in', () => {
      for (const role of ['bargaining_committee', 'health_safety_rep']) {
        const hrefs = getVisibleNavigationForExperience('staff', false, role).map(item => item.href);
        for (const refused of ['/dashboard/members', '/dashboard/correspondence', '/dashboard/clause-library']) {
          expect(hrefs, `${role} is redirected away from ${refused}`).not.toContain(refused);
        }
        expect(hrefs, role).toContain('/dashboard/workbench');
        expect(canAccessDashboardPath('/dashboard/grievances', getDashboardExperience(role), false)).toBe(true);
        expect(hrefs, role).toContain('/dashboard/inbox');
        expect(hrefs, role).toContain('/dashboard/settings');
      }
      for (const role of ['steward', 'chief_steward']) {
        const hrefs = getVisibleNavigationForExperience('staff', false, role).map(item => item.href);
        for (const offered of ['/dashboard/workbench', '/dashboard/members', '/dashboard/clause-library']) {
          expect(hrefs, `${role} may open ${offered}`).toContain(offered);
        }
      }
    });

    it('lands Clerk away from the canonical numeric guard refusal while offering its explicit letter destination', () => {
      const hrefs = getVisibleNavigationForExperience('staff', false, 'clerk').map(item => item.href);
      expect(getRoleLandingPath('clerk')).toBe('/dashboard/inbox');
      expect(getDualNavHomes('clerk').roleHomeHref).toBe('/dashboard/inbox');
      expect(hrefs).toContain('/dashboard/correspondence');
      expect(hrefs).toContain('/dashboard/claims');
      for (const refused of ['/dashboard/workbench', '/dashboard/members', '/dashboard/clause-library']) {
        expect(hrefs).not.toContain(refused);
      }
    });

    it.each(['member', 'clerk', 'admin'])('keeps %s own cases discoverable without changing the workspace or granting staff access', role => {
      const experience = getDashboardExperience(role);
      const home = getRoleLandingPath(role);
      for (const pilot of [false, true]) {
        const items = getVisibleNavigationForExperience(experience, pilot, role);
        const own = items.filter(item => item.href === '/dashboard/claims');
        expect(own).toHaveLength(1);
        expect(own[0].label).toBe('My Representation');
        expect(canAccessDashboardPath(own[0].href, experience, pilot, role)).toBe(true);
      }
      expect(getRoleLandingPath(role)).toBe(home);
      expect(getVisibleNavigationForExperience(experience, false, role).some(item => item.href === '/dashboard/workbench')).toBe(false);
    });

    it('adds no member case entry for a platform title and does not accumulate duplicates across renders', () => {
      expect(getVisibleNavigationForExperience('admin', false, 'platform_lead').some(item => item.href === '/dashboard/claims')).toBe(false);
      const first = getVisibleNavigationForExperience('staff', false, 'clerk');
      expect(getVisibleNavigationForExperience('staff', false, 'clerk')).toEqual(first);
      expect(getNavigationForExperience('staff').some(item => item.href === '/dashboard/claims')).toBe(false);
    });

    it.each(Object.values(UserRole))('offers correspondence for %s only when its local letter role permits it', role => {
      const localLetterRoles = ['steward', 'chief_steward', 'officer', 'president', 'vice_president', 'secretary_treasurer', 'admin', 'clerk'];
      expect(getVisibleNavigationForExperience('staff', false, role).some(item => item.href === '/dashboard/correspondence')).toBe(localLetterRoles.includes(role));
      expect(canAccessDashboardPath('/dashboard/correspondence', getDashboardExperience(role), true, role)).toBe(localLetterRoles.includes(role));
    });

    it('lands eligible specialized representatives on their scoped case workbench', () => {
      for (const role of ['bargaining_committee', 'health_safety_rep']) {
        expect(getRoleLandingPath(role)).toBe('/dashboard/workbench');
        expect(getDualNavHomes(role).roleHomeHref).toBe('/dashboard/workbench');
        expect(canAccessDashboardPath(getRoleLandingPath(role), getDashboardExperience(role), false)).toBe(true);
      }
      for (const role of ['steward', 'chief_steward']) {
        expect(getRoleLandingPath(role)).toBe('/dashboard/workbench');
      }
    });

    it('offers the security destination only to the roles its page admits', () => {
      for (const role of ['integration_manager', 'billing_manager', 'data_analytics_manager']) {
        expect(getVisibleNavigationForExperience('admin', false, role).some(item => item.href === '/dashboard/security'), role).toBe(false);
      }
      for (const role of ['app_owner', 'platform_lead']) {
        expect(getVisibleNavigationForExperience('admin', false, role).some(item => item.href === '/dashboard/security'), role).toBe(true);
      }
    });
  });
});
