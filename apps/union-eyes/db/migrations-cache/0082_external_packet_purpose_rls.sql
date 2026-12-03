-- Prospective source-owned private RPC stores. No member role, hierarchy role or legacy grant opens them.
ALTER TABLE public.ue_external_packet_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_external_packet_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ue_external_packet_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_external_packet_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ue_external_packet_requests,public.ue_external_packet_events FROM PUBLIC,union_eyes_runtime,union_eyes_system;
-- Exact command/column policies for the dedicated NOLOGIN constructor are installed with its attested programme.
