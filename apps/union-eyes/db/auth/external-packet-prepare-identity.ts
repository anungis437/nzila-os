/** Private constructor-only identity read. The ACTUAL source issuer must hold
 * existing sealed-export authority; no alternative person/session is accepted. */
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {readStructuralCasePersonSql} from './formal-person-source-interface'
import {EXTERNAL_PACKET_OWNER} from '../../lib/representation-workflows/external-packet-owner'
export const EXTERNAL_PACKET_PREPARE_IDENTITY_FUNCTION={schema:'public',name:'ue_external_packet_prepare_identity_v1',
 args:'source_org uuid, source_case uuid',returns:'jsonb',owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',
 searchPath:['pg_catalog'],callers:[EXTERNAL_PACKET_OWNER],body:`
DECLARE person jsonb;
BEGIN
 IF source_org::text IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
  OR public.ue_external_packet_actual_export_v1(source_org,source_case) IS NOT TRUE THEN RETURN NULL;END IF;
 ${readStructuralCasePersonSql('source_org','source_case','person')}
 IF (person->>'consistent') IS DISTINCT FROM 'true' OR (person->>'canonicalUserId') IS NULL THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('canonicalUserId',person->>'canonicalUserId','identityLineageSha256',person->>'identityLineageSha256');
END;`} as const
