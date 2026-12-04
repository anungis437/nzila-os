export const HANDOFF_PACKET_PRIVATE_ORG='ue.handoff_packet_source_org'
export const HANDOFF_PACKET_PRIVATE_ID='ue.handoff_packet_source_id'
export const HANDOFF_PACKET_PRIVATE_CASE='ue.handoff_packet_source_case'
export const HANDOFF_PACKET_PRIVATE_SOURCE_POLICY={table:'grievance_handoff_packets',name:'ue_handoff_packet_private_source',predicate:`organization_id::text=NULLIF(current_setting('${HANDOFF_PACKET_PRIVATE_ORG}',true),'') AND (id::text=NULLIF(current_setting('${HANDOFF_PACKET_PRIVATE_ID}',true),'') OR COALESCE(grievance_id,claim_id)::text=NULLIF(current_setting('${HANDOFF_PACKET_PRIVATE_CASE}',true),''))`} as const
