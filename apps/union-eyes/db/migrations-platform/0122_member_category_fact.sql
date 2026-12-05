-- Member category as a documented lifecycle fact (UEQ-AFP-08): an adopted rights policy can admit or exclude student, term,
-- casual and workforce-adjusted members for an event through an ordinary fact condition, from a recorded, reviewable source
-- rather than an assumption. Widens the facet domain only; every existing fact keeps its meaning.
ALTER TABLE public.ue_member_lifecycle_events DROP CONSTRAINT ue_member_fact_domain;
ALTER TABLE public.ue_member_lifecycle_events ADD CONSTRAINT ue_member_fact_domain CHECK(CASE facet WHEN 'represented_worker' THEN value IN('represented','not_represented','unknown')
 WHEN 'membership_card' THEN value IN('recorded','not_recorded','withdrawn','unknown')
 WHEN 'standing' THEN value IN('in_standing','exception_recorded','not_in_standing','unknown')
 WHEN 'representation_rights' THEN value IN('recorded','restricted','requires_review','unknown')
 WHEN 'democratic_rights' THEN value IN('recorded','restricted','requires_review','unknown')
 WHEN 'membership_status' THEN value IN('pending','active','on_leave','suspended','inactive','retired','unknown')
 WHEN 'membership_category' THEN value IN('regular','student','term','casual','workforce_adjusted','unknown') ELSE false END);
