-- PLATFORM_SQL 0111_health_safety_case_boundary
-- Additive typed provenance for NEW attributed intake only. Existing reports and raw claim_id fields are not linked or rewritten.
CREATE TABLE public.ue_health_safety_incident_bindings (
 incident_id uuid PRIMARY KEY REFERENCES public.workplace_incidents(id),
 organization_id uuid NOT NULL REFERENCES public.organizations(id),
 claim_id uuid REFERENCES public.claims(claim_id),grievance_id uuid REFERENCES public.grievances(id),
 bound_by text NOT NULL,bound_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT ue_hs_binding_exactly_one_case CHECK(num_nonnulls(claim_id,grievance_id)=1)
);
CREATE INDEX ue_hs_binding_organization ON public.ue_health_safety_incident_bindings(organization_id);
ALTER TABLE public.ue_health_safety_incident_bindings OWNER TO ue_v2_owner;
-- Dependent authority is installed by scoped0081/final post-auth compiler after platform117 and canonical helpers.
