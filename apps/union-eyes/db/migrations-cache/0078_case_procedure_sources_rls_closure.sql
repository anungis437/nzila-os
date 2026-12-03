-- Existing tables retain their FORCE-RLS geometry. No historical helper is installed or policy broadened.
-- New nullable composite keys are enforced by their physical FKs and the exact current-source policy compiler.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['grievance_procedure_bindings','grievance_procedural_facts','grievance_procedural_exceptions',
    'grievance_group_participants','grievance_representation_records','grievance_handoff_packets','claim_deadlines','grievance_deadlines','deadline_reminders','deadline_reassignment_convergence'] LOOP
    IF NOT EXISTS (SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
      WHERE c.oid=format('public.%I',t)::regclass AND c.relrowsecurity AND c.relforcerowsecurity
        AND r.rolname NOT IN ('union_eyes_runtime','union_eyes_system')) THEN
      RAISE EXCEPTION 'Case procedure source requires existing FORCE tenant RLS and separate ownership: %',t;
    END IF;
  END LOOP;
END $$;
