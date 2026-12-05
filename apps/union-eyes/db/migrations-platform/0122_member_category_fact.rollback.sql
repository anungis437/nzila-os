-- Rollback of 0122: restores the facet domain of 0108. Refused while any membership_category fact exists.
ALTER TABLE public.ue_member_lifecycle_events DROP CONSTRAINT ue_member_fact_domain;
ALTER TABLE public.ue_member_lifecycle_events ADD CONSTRAINT ue_member_fact_domain CHECK(CASE facet WHEN 'represented_worker' THEN value IN('represented','not_represented','unknown')
 WHEN 'membership_card' THEN value IN('recorded','not_recorded','withdrawn','unknown')
 WHEN 'standing' THEN value IN('in_standing','exception_recorded','not_in_standing','unknown')
 WHEN 'representation_rights' THEN value IN('recorded','restricted','requires_review','unknown')
 WHEN 'democratic_rights' THEN value IN('recorded','restricted','requires_review','unknown')
 WHEN 'membership_status' THEN value IN('pending','active','on_leave','suspended','inactive','retired','unknown') ELSE false END);
