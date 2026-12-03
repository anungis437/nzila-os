-- platform-migration:ohs_record_author: who recorded a member's preventive withdrawal and right-of-refusal record
-- (DEF-0B5-OHS-WITHDRAWAL-REFUSAL-NO-CASE-AUTHORITY).
-- A withdrawal holds the physician's name, the medical certificate date and the income replacement amounts, and a refusal holds the reprisal
-- complaint. Any steward of the organization could read and rewrite every such record, because the rows named nobody who held them. Each of the
-- two relations gains a nullable created_by (text, the session user id, as cnesst_filings.created_by already is), which the generic route sets
-- from the authenticated session on create. Reads and writes are then limited to the person who recorded the row (lib/cnesst/member-record-authority.ts).
-- Nothing is invented: a row written before this migration keeps NULL, names no holder, and is read or changed by nobody through the routes until
-- the organization decides who holds it. No backfill, no key, no RLS or grant change.
-- Each column this migration adds is tagged, so the rollback removes exactly those, and refuses while one holds a value. One that already exists as
-- text is left alone and untagged; one of another type is refused.
DO $ohs_author$
DECLARE
  r record;
  target regclass;
  found_type text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES ('preventive_withdrawals'), ('right_of_refusal_events')) AS v(table_name) ORDER BY table_name
  LOOP
    target := to_regclass(format('public.%I', r.table_name));
    IF target IS NULL THEN
      RAISE EXCEPTION 'platform ohs record author fail-closed: public.% does not exist (platform 0061 declared-absent-relations not applied).', r.table_name;
    END IF;
    SELECT format_type(a.atttypid, a.atttypmod) INTO found_type
      FROM pg_attribute a WHERE a.attrelid = target AND a.attname = 'created_by' AND a.attnum > 0 AND NOT a.attisdropped;
    IF found_type IS NULL THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN created_by text', r.table_name);
      EXECUTE format('COMMENT ON COLUMN public.%I.created_by IS %L', r.table_name, 'platform-migration:ohs_record_author:column');
    ELSIF found_type <> 'text' THEN
      RAISE EXCEPTION 'platform ohs record author fail-closed: public.%.created_by is %, not text.', r.table_name, found_type;
    END IF;
  END LOOP;
END
$ohs_author$;
