-- Rollback for 0097_grievance_handoff_packets. Drops the handoff packet table, its triggers and functions. Destroys the record
-- of what was handed to whom: forward recovery only, and only with explicit human approval after export.
DROP TABLE IF EXISTS public.grievance_handoff_packets;
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.grievance_handoff_packet_append_only();
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.grievance_handoff_packet_guard();
