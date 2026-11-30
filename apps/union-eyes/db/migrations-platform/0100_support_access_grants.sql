-- PLATFORM_SQL 0100_support_access_grants
--
-- OPS-02 support and break-glass access. Platform staff had no governed way to reach one organization's data for
-- support: the emergency/break-glass routes answer 501 and no platform capability grants case access. This table is
-- the lifecycle of a support grant inside one organization (a two-person rule): an administrator of the organization
-- requests read-only access for a named platform staff member (the grantee), with a reason and a bounded duration; a
-- second administrator, neither the requester nor the grantee, approves or denies it; an approved grant is live only
-- until expires_at (decided_at + duration) and may be revoked earlier. The grantee may use it only while also holding a
-- live platform-staff mandate. Rows are never deleted.
--
-- Constraints hold the invariants the service also checks: the approver is distinct from the requester and the
-- grantee, the grantee is not the requester, a decided
-- row carries its decider and time, an approved row carries its expiry, the duration is 1-240 minutes, and the
-- scope is read-only.
--
-- Tenant-scoped (organization_id uuid not null). RLS is scoped (cache) 0073. Registered UNQUALIFIED.
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_support_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  grantee_user_id text NOT NULL,
  requested_by text NOT NULL,
  reason varchar(1000) NOT NULL,
  scope varchar(20) NOT NULL DEFAULT 'read',
  duration_minutes integer NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'requested',
  decided_by text,
  decided_at timestamptz,
  decision_note varchar(1000),
  expires_at timestamptz,
  revoked_by text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ue_support_access_grants_status_check
    CHECK (status IN ('requested', 'approved', 'denied', 'revoked')),
  CONSTRAINT ue_support_access_grants_scope_check CHECK (scope IN ('read')),
  CONSTRAINT ue_support_access_grants_duration_check CHECK (duration_minutes BETWEEN 1 AND 240),
  CONSTRAINT ue_support_access_grants_grantee_not_requester CHECK (grantee_user_id <> requested_by),
  CONSTRAINT ue_support_access_grants_approver_distinct
    CHECK (decided_by IS NULL OR (decided_by <> requested_by AND decided_by <> grantee_user_id)),
  CONSTRAINT ue_support_access_grants_decision_recorded
    CHECK (status = 'requested' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT ue_support_access_grants_approval_expires
    CHECK (status NOT IN ('approved', 'revoked') OR expires_at IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ue_support_access_grants_org_idx
  ON public.ue_support_access_grants (organization_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ue_support_access_grants_grantee_idx
  ON public.ue_support_access_grants (organization_id, grantee_user_id, status);
