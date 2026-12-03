/** Current source closure of released intake/transcript invariants and retained own submissions. */
import type {PhysicalGuardContract} from './physical-guard-catalog'
export const DOCUMENT_ADMISSION_GUARDS: readonly PhysicalGuardContract[] = [
  {
    "source": "apps/union-eyes/db/auth/document-admission-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0022_document_intake_and_transcription.sql",
        "sha256": "0073f1b820a8614a659939204f886d4c1b0a8918d6cf2766f0581d50cd2d6ed1"
      },
      {
        "path": "apps/union-eyes/db/migrations-platform/0080_document_intake_matter_binding.sql",
        "sha256": "2361841f9c55fc9a2881b8e2e06bfea7d55c8397c98f0b54b875fd31e9ed4f48"
      },
      {
        "path": "apps/union-eyes/db/migrations-platform/0105_member_submission_retention.sql",
        "sha256": "7a718742ca632a7f5bd5890f4107fa9e59d0dfa763c7f3aad76967073e1a89ce"
      }
    ],
    "tables": [
      "document_intakes",
      "document_links",
      "document_transcript_publications",
      "document_transcript_revisions",
      "document_versions",
      "documents"
    ],
    "functions": [
      {
        "name": "ue_document_intakes_guard",
        "body": "\nDECLARE\n  v_version record;\nBEGIN\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'document_intakes rows are never deleted' USING ERRCODE = '23000';\n  END IF;\n\n  IF TG_OP = 'INSERT' THEN\n    IF NEW.status <> 'open' THEN\n      RAISE EXCEPTION 'an intake starts open' USING ERRCODE = '23000';\n    END IF;\n    RETURN NEW;\n  END IF;\n\n  IF NEW.id IS DISTINCT FROM OLD.id\n     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id\n     OR NEW.principal_user_id IS DISTINCT FROM OLD.principal_user_id\n     OR NEW.operation IS DISTINCT FROM OLD.operation\n     OR NEW.target_document_id IS DISTINCT FROM OLD.target_document_id\n     OR NEW.storage_key IS DISTINCT FROM OLD.storage_key\n     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename\n     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type\n     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes\n     OR NEW.content_hash IS DISTINCT FROM OLD.content_hash\n     OR NEW.created_at IS DISTINCT FROM OLD.created_at\n     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN\n    RAISE EXCEPTION 'the identity of an intake is immutable' USING ERRCODE = '23000';\n  END IF;\n\n  IF OLD.status = 'accepted' THEN\n    RAISE EXCEPTION 'an accepted intake is terminal' USING ERRCODE = '23000';\n  END IF;\n\n  IF OLD.status IN ('cancelled', 'expired') AND NEW.status <> OLD.status THEN\n    RAISE EXCEPTION 'a % intake is terminal', OLD.status USING ERRCODE = '23000';\n  END IF;\n\n  IF OLD.status = 'open' AND NEW.status <> 'open' THEN\n    IF NEW.status = 'expired' AND now() < OLD.expires_at THEN\n      RAISE EXCEPTION 'an intake cannot expire before its expiry' USING ERRCODE = '23000';\n    END IF;\n    IF NEW.status = 'accepted' THEN\n      IF now() >= OLD.expires_at THEN\n        RAISE EXCEPTION 'an expired intake cannot be accepted' USING ERRCODE = '23000';\n      END IF;\n      -- Acceptance must name the exact version that holds this exact object, with the checksum the server computed.\n      SELECT dv.document_id, dv.organization_id, dv.storage_key, dv.content_hash\n        INTO v_version\n        FROM public.document_versions dv\n       WHERE dv.id = NEW.accepted_version_id;\n      IF NOT FOUND\n         OR v_version.document_id IS DISTINCT FROM NEW.accepted_document_id\n         OR v_version.organization_id IS DISTINCT FROM OLD.organization_id\n         OR v_version.storage_key IS DISTINCT FROM OLD.storage_key\n         OR v_version.content_hash IS DISTINCT FROM OLD.content_hash THEN\n        RAISE EXCEPTION 'an intake can only be accepted by the version that holds its object' USING ERRCODE = '23000';\n      END IF;\n      IF OLD.operation = 'append_version' AND NEW.accepted_document_id IS DISTINCT FROM OLD.target_document_id THEN\n        RAISE EXCEPTION 'an intake can only be accepted into its target document' USING ERRCODE = '23000';\n      END IF;\n    END IF;\n  END IF;\n\n  IF NEW.object_state IS DISTINCT FROM OLD.object_state THEN\n    IF OLD.object_state = 'present' AND NEW.object_state = 'attached' AND NEW.status = 'accepted' THEN\n      NULL;\n    ELSIF NEW.object_state IN ('deletion_pending', 'deleted', 'deletion_failed')\n          AND OLD.object_state IN ('present', 'deletion_pending', 'deletion_failed')\n          AND NEW.status IN ('cancelled', 'expired') THEN\n      -- An object any version references is attached to a document and is never deleted.\n      IF EXISTS (\n        SELECT 1 FROM public.document_versions dv\n         WHERE dv.organization_id = OLD.organization_id AND dv.storage_key = OLD.storage_key\n      ) THEN\n        RAISE EXCEPTION 'an object that a document version references cannot be deleted' USING ERRCODE = '23000';\n      END IF;\n    ELSE\n      RAISE EXCEPTION 'illegal object state transition % -> %', OLD.object_state, NEW.object_state USING ERRCODE = '23000';\n    END IF;\n  END IF;\n\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_document_transcript_revisions_guard",
        "body": "\nDECLARE\n  v_doc_org uuid;\n  v_ver record;\n  v_head integer;\n  v_base record;\nBEGIN\n  IF TG_OP <> 'INSERT' THEN\n    RAISE EXCEPTION 'transcript revisions are append-only' USING ERRCODE = '23000';\n  END IF;\n\n  SELECT organization_id INTO v_doc_org FROM public.documents WHERE id = NEW.document_id;\n  SELECT organization_id, document_id, content_hash INTO v_ver FROM public.document_versions WHERE id = NEW.version_id;\n  IF v_doc_org IS DISTINCT FROM NEW.organization_id\n     OR v_ver.organization_id IS DISTINCT FROM NEW.organization_id\n     OR v_ver.document_id IS DISTINCT FROM NEW.document_id THEN\n    RAISE EXCEPTION 'a transcript belongs to one version of one document of one organization' USING ERRCODE = '23000';\n  END IF;\n  IF v_ver.content_hash IS DISTINCT FROM NEW.source_content_hash THEN\n    RAISE EXCEPTION 'a transcript records the content hash of the version it was read from' USING ERRCODE = '23000';\n  END IF;\n\n  SELECT max(revision_no) INTO v_head FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id;\n  IF NEW.revision_no IS DISTINCT FROM coalesce(v_head, 0) + 1 THEN\n    RAISE EXCEPTION 'transcript revisions are contiguous (head %, got %)', coalesce(v_head, 0), NEW.revision_no USING ERRCODE = '23000';\n  END IF;\n\n  IF NEW.state = 'human_reviewed' THEN\n    SELECT state, authored_by INTO v_base FROM public.document_transcript_revisions\n     WHERE document_id = NEW.document_id AND version_id = NEW.version_id AND revision_no = NEW.base_revision_no;\n    -- Review is independent: the reviewer is not the author of the human draft being reviewed.\n    IF v_base.state = 'human_draft' AND v_base.authored_by = NEW.reviewed_by THEN\n      RAISE EXCEPTION 'a transcript cannot be reviewed by its own author' USING ERRCODE = '23000';\n    END IF;\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_document_transcript_publications_guard",
        "body": "\nDECLARE\n  v_rev record;\n  v_head integer;\nBEGIN\n  IF TG_OP <> 'INSERT' THEN\n    RAISE EXCEPTION 'transcript publications are append-only' USING ERRCODE = '23000';\n  END IF;\n  SELECT organization_id, state, text_hash INTO v_rev FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id AND revision_no = NEW.revision_no;\n  IF NOT FOUND OR v_rev.organization_id IS DISTINCT FROM NEW.organization_id THEN\n    RAISE EXCEPTION 'the published revision does not exist in this organization' USING ERRCODE = '23000';\n  END IF;\n  IF v_rev.state <> 'human_reviewed' THEN\n    RAISE EXCEPTION 'only a human-reviewed revision can be published as evidence' USING ERRCODE = '23000';\n  END IF;\n  IF v_rev.text_hash IS DISTINCT FROM NEW.text_hash THEN\n    RAISE EXCEPTION 'the publication must carry the hash of the revision text' USING ERRCODE = '23000';\n  END IF;\n  SELECT max(revision_no) INTO v_head FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id;\n  IF NEW.revision_no IS DISTINCT FROM v_head THEN\n    RAISE EXCEPTION 'only the head revision can be published' USING ERRCODE = '23000';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "document_intakes_matter_immutable",
        "body": "\nBEGIN\n  IF NEW.matter_type IS DISTINCT FROM OLD.matter_type OR NEW.matter_id IS DISTINCT FROM OLD.matter_id THEN\n    RAISE EXCEPTION 'document_intakes: the matter of an intake cannot change' USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_document_intakes_guard_v2",
        "body": "\nDECLARE\n  v_version record;\nBEGIN\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'document_intakes rows are never deleted' USING ERRCODE = '23000';\n  END IF;\n\n  IF TG_OP = 'INSERT' THEN\n    IF NEW.status <> 'open' THEN\n      RAISE EXCEPTION 'an intake starts open' USING ERRCODE = '23000';\n    END IF;\n    RETURN NEW;\n  END IF;\n\n  IF NEW.id IS DISTINCT FROM OLD.id\n     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id\n     OR NEW.principal_user_id IS DISTINCT FROM OLD.principal_user_id\n     OR NEW.operation IS DISTINCT FROM OLD.operation\n     OR NEW.target_document_id IS DISTINCT FROM OLD.target_document_id\n     OR NEW.storage_key IS DISTINCT FROM OLD.storage_key\n     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename\n     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type\n     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes\n     OR NEW.content_hash IS DISTINCT FROM OLD.content_hash\n     OR NEW.created_at IS DISTINCT FROM OLD.created_at\n     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN\n    RAISE EXCEPTION 'the identity of an intake is immutable' USING ERRCODE = '23000';\n  END IF;\n\n  IF OLD.status = 'accepted' THEN\n    RAISE EXCEPTION 'an accepted intake is terminal' USING ERRCODE = '23000';\n  END IF;\n\n  IF OLD.status IN ('cancelled', 'expired') AND NEW.status <> OLD.status THEN\n    RAISE EXCEPTION 'a % intake is terminal', OLD.status USING ERRCODE = '23000';\n  END IF;\n\n  IF OLD.status = 'open' AND NEW.status <> 'open' THEN\n    IF NEW.status = 'expired' AND now() < OLD.expires_at THEN\n      RAISE EXCEPTION 'an intake cannot expire before its expiry' USING ERRCODE = '23000';\n    END IF;\n    IF NEW.status = 'accepted' THEN\n      IF now() >= OLD.expires_at THEN\n        RAISE EXCEPTION 'an expired intake cannot be accepted' USING ERRCODE = '23000';\n      END IF;\n      -- Acceptance must name the exact version that holds this exact object, with the checksum the server computed.\n      SELECT dv.document_id, dv.organization_id, dv.storage_key, dv.content_hash\n        INTO v_version\n        FROM public.document_versions dv\n       WHERE dv.id = NEW.accepted_version_id;\n      IF NOT FOUND\n         OR v_version.document_id IS DISTINCT FROM NEW.accepted_document_id\n         OR v_version.organization_id IS DISTINCT FROM OLD.organization_id\n         OR v_version.storage_key IS DISTINCT FROM OLD.storage_key\n         OR v_version.content_hash IS DISTINCT FROM OLD.content_hash THEN\n        RAISE EXCEPTION 'an intake can only be accepted by the version that holds its object' USING ERRCODE = '23000';\n      END IF;\n      IF OLD.operation = 'append_version' AND NEW.accepted_document_id IS DISTINCT FROM OLD.target_document_id THEN\n        RAISE EXCEPTION 'an intake can only be accepted into its target document' USING ERRCODE = '23000';\n      END IF;\n    END IF;\n  END IF;\n\n  IF NEW.object_state IS DISTINCT FROM OLD.object_state THEN\n    IF OLD.object_state = 'present' AND NEW.object_state = 'attached' AND NEW.status = 'accepted' THEN\n      NULL;\n    ELSIF NEW.object_state IN ('deletion_pending', 'deleted', 'deletion_failed')\n          AND OLD.object_state IN ('present', 'deletion_pending', 'deletion_failed')\n          AND NEW.status IN ('cancelled', 'expired') THEN\n      -- An object any version references is attached to a document and is never deleted.\n      IF EXISTS (\n        SELECT 1 FROM public.document_versions dv\n         WHERE dv.organization_id = OLD.organization_id AND dv.storage_key = OLD.storage_key\n      ) THEN\n        RAISE EXCEPTION 'an object that a document version references cannot be deleted' USING ERRCODE = '23000';\n      END IF;\n    ELSE\n      RAISE EXCEPTION 'illegal object state transition % -> %', OLD.object_state, NEW.object_state USING ERRCODE = '23000';\n    END IF;\n  END IF;\n\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_document_transcript_revisions_guard_v2",
        "body": "\nDECLARE\n  v_doc_org uuid;\n  v_ver record;\n  v_head integer;\n  v_base record;\nBEGIN\n  IF TG_OP <> 'INSERT' THEN\n    RAISE EXCEPTION 'transcript revisions are append-only' USING ERRCODE = '23000';\n  END IF;\n\n  SELECT organization_id INTO v_doc_org FROM public.documents WHERE id = NEW.document_id;\n  SELECT organization_id, document_id, content_hash INTO v_ver FROM public.document_versions WHERE id = NEW.version_id;\n  IF v_doc_org IS DISTINCT FROM NEW.organization_id\n     OR v_ver.organization_id IS DISTINCT FROM NEW.organization_id\n     OR v_ver.document_id IS DISTINCT FROM NEW.document_id THEN\n    RAISE EXCEPTION 'a transcript belongs to one version of one document of one organization' USING ERRCODE = '23000';\n  END IF;\n  IF v_ver.content_hash IS DISTINCT FROM NEW.source_content_hash THEN\n    RAISE EXCEPTION 'a transcript records the content hash of the version it was read from' USING ERRCODE = '23000';\n  END IF;\n\n  SELECT max(revision_no) INTO v_head FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id;\n  IF NEW.revision_no IS DISTINCT FROM coalesce(v_head, 0) + 1 THEN\n    RAISE EXCEPTION 'transcript revisions are contiguous (head %, got %)', coalesce(v_head, 0), NEW.revision_no USING ERRCODE = '23000';\n  END IF;\n\n  IF NEW.state = 'human_reviewed' THEN\n    SELECT state, authored_by INTO v_base FROM public.document_transcript_revisions\n     WHERE document_id = NEW.document_id AND version_id = NEW.version_id AND revision_no = NEW.base_revision_no;\n    -- Review is independent: the reviewer is not the author of the human draft being reviewed.\n    IF v_base.state = 'human_draft' AND v_base.authored_by = NEW.reviewed_by THEN\n      RAISE EXCEPTION 'a transcript cannot be reviewed by its own author' USING ERRCODE = '23000';\n    END IF;\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_document_transcript_publications_guard_v2",
        "body": "\nDECLARE\n  v_rev record;\n  v_head integer;\nBEGIN\n  IF TG_OP <> 'INSERT' THEN\n    RAISE EXCEPTION 'transcript publications are append-only' USING ERRCODE = '23000';\n  END IF;\n  SELECT organization_id, state, text_hash INTO v_rev FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id AND revision_no = NEW.revision_no;\n  IF NOT FOUND OR v_rev.organization_id IS DISTINCT FROM NEW.organization_id THEN\n    RAISE EXCEPTION 'the published revision does not exist in this organization' USING ERRCODE = '23000';\n  END IF;\n  IF v_rev.state <> 'human_reviewed' THEN\n    RAISE EXCEPTION 'only a human-reviewed revision can be published as evidence' USING ERRCODE = '23000';\n  END IF;\n  IF v_rev.text_hash IS DISTINCT FROM NEW.text_hash THEN\n    RAISE EXCEPTION 'the publication must carry the hash of the revision text' USING ERRCODE = '23000';\n  END IF;\n  SELECT max(revision_no) INTO v_head FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id;\n  IF NEW.revision_no IS DISTINCT FROM v_head THEN\n    RAISE EXCEPTION 'only the head revision can be published' USING ERRCODE = '23000';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "document_intakes_matter_immutable_v2",
        "body": "\nBEGIN\n  IF NEW.matter_type IS DISTINCT FROM OLD.matter_type OR NEW.matter_id IS DISTINCT FROM OLD.matter_id THEN\n    RAISE EXCEPTION 'document_intakes: the matter of an intake cannot change' USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_member_submission_retention_guard",
        "body": "\nDECLARE prior jsonb; candidate jsonb; source_document uuid; parent record;\nBEGIN\n  IF TG_OP='UPDATE' AND to_jsonb(NEW)=to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF TG_OP<>'INSERT' THEN prior:=to_jsonb(OLD); END IF;\n  IF TG_OP<>'DELETE' THEN candidate:=to_jsonb(NEW); END IF;\n  IF TG_TABLE_NAME='documents' THEN\n    IF prior->>'document_type'='member_submission' OR candidate->>'document_type'='member_submission' THEN\n      IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_ORIGINAL_RETAINED' USING ERRCODE='23514'; END IF;\n      NEW.created_at:=transaction_timestamp(); NEW.updated_at:=transaction_timestamp(); NEW.uploaded_at:=transaction_timestamp();\n    END IF;\n    IF TG_OP='DELETE' THEN RETURN OLD; END IF;\n    RETURN NEW;\n  END IF;\n  IF TG_TABLE_NAME NOT IN ('document_versions','document_links') THEN\n    RAISE EXCEPTION 'MEMBER_SUBMISSION_UNOWNED_TRIGGER_TARGET' USING ERRCODE='23514';\n  END IF;\n  IF prior IS NOT NULL THEN\n    SELECT d.*,d.xmin AS source_xmin INTO parent FROM public.documents d WHERE d.id=(prior->>'document_id')::uuid;\n    IF FOUND AND parent.document_type='member_submission' THEN\n      RAISE EXCEPTION 'MEMBER_SUBMISSION_ORIGINAL_RETAINED' USING ERRCODE='23514';\n    END IF;\n  END IF;\n  IF TG_OP='DELETE' THEN RETURN OLD; END IF;\n  source_document:=(candidate->>'document_id')::uuid;\n  SELECT d.*,d.xmin AS source_xmin INTO parent FROM public.documents d WHERE d.id=source_document;\n  IF NOT FOUND OR parent.organization_id::text IS DISTINCT FROM candidate->>'organization_id' THEN\n    RAISE EXCEPTION 'DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  IF parent.document_type='member_submission' THEN\n    IF TG_OP<>'INSERT' OR public.ue_case_domain_row_current(parent.source_xmin) IS NOT TRUE\n      OR parent.created_at<transaction_timestamp() THEN\n      RAISE EXCEPTION 'MEMBER_SUBMISSION_ORIGINAL_RETAINED' USING ERRCODE='23514';\n    END IF;\n    IF TG_TABLE_NAME='document_versions' THEN\n      IF NEW.version_no<>1 OR EXISTS(SELECT FROM public.document_versions v WHERE v.document_id=source_document) THEN\n        RAISE EXCEPTION 'MEMBER_SUBMISSION_VERSION_EXPANSION_DENIED' USING ERRCODE='23514';\n      END IF;\n      NEW.uploaded_at:=transaction_timestamp();\n    ELSE\n      IF EXISTS(SELECT FROM public.document_links l WHERE l.document_id=source_document) THEN\n        RAISE EXCEPTION 'MEMBER_SUBMISSION_LINK_EXPANSION_DENIED' USING ERRCODE='23514';\n      END IF;\n      NEW.linked_at:=transaction_timestamp();\n    END IF;\n  END IF;\n  RETURN NEW;\nEND;\n",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_member_submission_genesis_guard",
        "body": "\nDECLARE source_document uuid; actor text:=NULLIF(current_setting('app.current_user_id',true),'');\n  i record; d record; v record; l record;\n  c record; receipt jsonb; key_digest text; found_rows integer;\nBEGIN\n  IF TG_TABLE_NAME='documents' THEN\n    IF NEW.document_type IS DISTINCT FROM 'member_submission' THEN RETURN NULL; END IF;\n    source_document:=NEW.id;\n  ELSIF TG_TABLE_NAME='document_intakes' THEN\n    IF NEW.matter_type IS DISTINCT FROM 'primary_case_member_submission_v1' OR NEW.status<>'accepted' THEN RETURN NULL; END IF;\n    source_document:=NEW.accepted_document_id;\n  ELSE RAISE EXCEPTION 'MEMBER_SUBMISSION_UNOWNED_GENESIS_TARGET' USING ERRCODE='23514'; END IF;\n  SELECT count(*) INTO found_rows FROM public.document_intakes x WHERE x.accepted_document_id=source_document\n    AND x.matter_type='primary_case_member_submission_v1' AND x.status='accepted';\n  IF found_rows<>1 THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_ACCEPTED_INTAKE_REQUIRED' USING ERRCODE='23514'; END IF;\n  SELECT x.*,x.xmin AS source_xmin INTO i FROM public.document_intakes x WHERE x.accepted_document_id=source_document\n    AND x.matter_type='primary_case_member_submission_v1' AND x.status='accepted';\n  IF actor IS NULL OR i.principal_user_id IS DISTINCT FROM actor\n    OR i.organization_id::text IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')\n    OR NULLIF(current_setting('app.authority_delegation_id',true),'') IS NOT NULL\n    OR user_management.auth_business_org_authorized(i.organization_id,NULL::text[]) IS NOT TRUE THEN\n    RAISE EXCEPTION 'MEMBER_SUBMISSION_VERIFIED_SELF_SESSION_REQUIRED' USING ERRCODE='42501';\n  END IF;\n  -- Necessary live-standing filter only; this never grants generic document modification.\n  IF public.ue_case_domain_authorized(i.organization_id,i.matter_id,'case:comment') IS NOT TRUE THEN\n    RAISE EXCEPTION 'MEMBER_SUBMISSION_CURRENT_STANDING_REQUIRED' USING ERRCODE='42501';\n  END IF;\n  SELECT * INTO c FROM public.claims x WHERE x.organization_id=i.organization_id AND x.claim_id=i.matter_id;\n  IF NOT FOUND OR c.member_id IS DISTINCT FROM actor OR c.status::text NOT IN ('submitted','under_review','assigned','investigation','pending_documentation')\n    OR c.closed_at IS NOT NULL OR c.resolution_outcome='escalated_to_grievance'\n    OR NULLIF(c.metadata->>'escalatedGrievanceId','') IS NOT NULL OR NULLIF(c.metadata->>'escalationKernelIdentity','') IS NOT NULL\n    OR EXISTS(SELECT FROM public.grievances g WHERE g.organization_id=i.organization_id AND g.id=i.matter_id)\n    OR EXISTS(SELECT FROM public.case_authority_scopes s WHERE s.organization_id=i.organization_id AND s.case_id=i.matter_id\n      AND (s.grievance_id IS NOT NULL OR s.grievance_mirror_id IS NOT NULL)) THEN\n    RAISE EXCEPTION 'MEMBER_SUBMISSION_OWN_OPEN_PRIMARY_REQUIRED' USING ERRCODE='42501';\n  END IF;\n  SELECT x.*,x.xmin AS source_xmin INTO d FROM public.documents x WHERE x.id=source_document;\n  SELECT x.*,x.xmin AS source_xmin INTO v FROM public.document_versions x WHERE x.id=i.accepted_version_id;\n  SELECT count(*) INTO found_rows FROM public.document_versions x WHERE x.document_id=source_document;\n  IF found_rows<>1 THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_EXACT_ORIGINAL_VERSION_REQUIRED' USING ERRCODE='23514'; END IF;\n  SELECT count(*) INTO found_rows FROM public.document_links x WHERE x.document_id=source_document;\n  IF found_rows<>1 THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_EXACT_ORIGINAL_LINK_REQUIRED' USING ERRCODE='23514'; END IF;\n  SELECT x.*,x.xmin AS source_xmin INTO l FROM public.document_links x WHERE x.document_id=source_document;\n  IF public.ue_case_domain_row_current(d.source_xmin) IS NOT TRUE OR public.ue_case_domain_row_current(v.source_xmin) IS NOT TRUE\n    OR public.ue_case_domain_row_current(l.source_xmin) IS NOT TRUE OR public.ue_case_domain_row_current(i.source_xmin) IS NOT TRUE THEN\n    RAISE EXCEPTION 'MEMBER_SUBMISSION_ATOMIC_GENESIS_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  IF i.operation<>'create_document' OR i.target_document_id IS NOT NULL OR i.object_state<>'attached' OR i.accepted_at IS NULL\n    OR d.organization_id IS DISTINCT FROM i.organization_id OR d.uploaded_by IS DISTINCT FROM actor\n    OR d.document_type IS DISTINCT FROM 'member_submission' OR d.privacy_label::text IS DISTINCT FROM 'case_restricted'\n    OR d.blob_path IS DISTINCT FROM i.storage_key OR d.sha256 IS DISTINCT FROM i.content_hash OR d.checksum IS DISTINCT FROM i.content_hash\n    OR d.size_bytes IS DISTINCT FROM i.size_bytes OR d.file_size::bigint IS DISTINCT FROM i.size_bytes\n    OR d.mime_type IS DISTINCT FROM i.mime_type OR d.content_type IS DISTINCT FROM i.mime_type\n    OR d.filename IS DISTINCT FROM i.original_filename OR NULLIF(btrim(d.blob_container),'') IS NULL\n    OR d.source_system IS NOT NULL OR d.external_document_id IS NOT NULL OR d.import_batch_id IS NOT NULL\n    OR v.organization_id IS DISTINCT FROM i.organization_id OR v.document_id IS DISTINCT FROM d.id OR v.version_no<>1\n    OR v.uploaded_by IS DISTINCT FROM actor OR v.storage_key IS DISTINCT FROM i.storage_key OR v.content_hash IS DISTINCT FROM i.content_hash\n    OR l.organization_id IS DISTINCT FROM i.organization_id OR l.document_id IS DISTINCT FROM d.id\n    OR l.linked_entity_type::text IS DISTINCT FROM 'case' OR l.linked_entity_id IS DISTINCT FROM i.matter_id OR l.linked_by IS DISTINCT FROM actor THEN\n    RAISE EXCEPTION 'MEMBER_SUBMISSION_SOURCE_TUPLE_MISMATCH' USING ERRCODE='23514';\n  END IF;\n  key_digest:=encode(sha256(convert_to(i.storage_key,'UTF8')),'hex'); receipt:=v.metadata->'caseSubmission';\n  IF receipt IS NULL OR NOT(receipt @> jsonb_build_object('purpose','ue_case_evidence_admission_v1','version',1,'mode','member_submission',\n    'intakeId',i.id::text,'caseKind','claim','caseId',i.matter_id::text,'documentId',d.id::text,'versionId',v.id::text,\n    'principalUserId',actor,'contentHash',i.content_hash,'storageKeyDigest',key_digest,'sizeBytes',i.size_bytes,'mimeType',i.mime_type))\n    OR receipt->'scan'->>'status' IS DISTINCT FROM 'clean' OR receipt->'scan'->>'engine' IS DISTINCT FROM 'clamav'\n    OR NULLIF(receipt->'scan'->>'scannedAt','') IS NULL THEN\n    RAISE EXCEPTION 'MEMBER_SUBMISSION_ADMISSION_RECEIPT_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  BEGIN\n    IF NOT isfinite((receipt->'scan'->>'scannedAt')::timestamptz) THEN RAISE EXCEPTION 'Invalid scan instant'; END IF;\n  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_ADMISSION_RECEIPT_REQUIRED' USING ERRCODE='23514'; END;\n  IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=i.organization_id AND a.user_id=actor\n    AND a.action='document.case_submission.accept' AND a.resource_type='documents' AND a.resource_id=d.id::text\n    AND public.ue_case_domain_row_current(a.xmin) AND a.details @> jsonb_build_object('intakeId',i.id::text,'versionId',v.id::text,\n      'caseKind','claim','caseId',i.matter_id::text,'mode','member_submission','contentHash',i.content_hash,'storageKeyDigest',key_digest))\n    OR NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=i.organization_id AND a.user_id=actor\n      AND a.action='document.intake.accept' AND a.resource_type='document_intakes' AND a.resource_id=i.id::text\n      AND public.ue_case_domain_row_current(a.xmin) AND a.details @> jsonb_build_object('documentId',d.id::text,'versionId',v.id::text)) THEN\n    RAISE EXCEPTION 'MEMBER_SUBMISSION_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  RETURN NULL;\nEND;\n",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": [
      {
        "table_name": "document_intakes",
        "name": "document_intakes_guard",
        "function_name": "ue_document_intakes_guard_v2",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER document_intakes_guard BEFORE INSERT OR UPDATE OR DELETE ON public.document_intakes FOR EACH ROW EXECUTE FUNCTION public.ue_document_intakes_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "document_intakes",
        "name": "document_intakes_matter_immutable",
        "function_name": "document_intakes_matter_immutable_v2",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER document_intakes_matter_immutable BEFORE UPDATE ON public.document_intakes FOR EACH ROW EXECUTE FUNCTION public.document_intakes_matter_immutable_v2();",
        "args_hex": ""
      },
      {
        "table_name": "document_transcript_revisions",
        "name": "document_transcript_revisions_guard",
        "function_name": "ue_document_transcript_revisions_guard_v2",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER document_transcript_revisions_guard BEFORE INSERT OR UPDATE OR DELETE ON public.document_transcript_revisions FOR EACH ROW EXECUTE FUNCTION public.ue_document_transcript_revisions_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "document_transcript_publications",
        "name": "document_transcript_publications_guard",
        "function_name": "ue_document_transcript_publications_guard_v2",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER document_transcript_publications_guard BEFORE INSERT OR UPDATE OR DELETE ON public.document_transcript_publications FOR EACH ROW EXECUTE FUNCTION public.ue_document_transcript_publications_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "documents",
        "name": "member_submission_retention",
        "function_name": "ue_member_submission_retention_guard",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER member_submission_retention BEFORE INSERT OR UPDATE OR DELETE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_retention_guard();",
        "args_hex": ""
      },
      {
        "table_name": "document_versions",
        "name": "member_submission_retention",
        "function_name": "ue_member_submission_retention_guard",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER member_submission_retention BEFORE INSERT OR UPDATE OR DELETE ON public.document_versions FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_retention_guard();",
        "args_hex": ""
      },
      {
        "table_name": "document_links",
        "name": "member_submission_retention",
        "function_name": "ue_member_submission_retention_guard",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER member_submission_retention BEFORE INSERT OR UPDATE OR DELETE ON public.document_links FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_retention_guard();",
        "args_hex": ""
      },
      {
        "table_name": "documents",
        "name": "member_submission_document_genesis",
        "function_name": "ue_member_submission_genesis_guard",
        "tgtype": 5,
        "tgdeferrable": true,
        "tginitdeferred": true,
        "definition": "CREATE CONSTRAINT TRIGGER member_submission_document_genesis AFTER INSERT ON public.documents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_genesis_guard();",
        "args_hex": ""
      },
      {
        "table_name": "document_intakes",
        "name": "member_submission_intake_genesis",
        "function_name": "ue_member_submission_genesis_guard",
        "tgtype": 17,
        "tgdeferrable": true,
        "tginitdeferred": true,
        "definition": "CREATE CONSTRAINT TRIGGER member_submission_intake_genesis AFTER UPDATE ON public.document_intakes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_genesis_guard();",
        "args_hex": ""
      }
    ]
  }
]
