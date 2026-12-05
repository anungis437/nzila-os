/** Same-tenant agreement linkage for procedural rules. The existing agreement history table is contained and grants
 * no runtime authority. Instead, an authoritative current agreement snapshot is sealed inside the already immutable
 * reviewed rule definition. This binds recorded version/hash metadata; it does not certify document bytes or legal scope. */
import { loadProcedureParentIn, type ProcedureCaseKind } from './case-source';
import { sql } from 'drizzle-orm';
import { ApiError } from '@/lib/api/errors';
import type { RLSTx } from '@/lib/db/with-rls-context';
import { calendarDayInZone } from '@/lib/deadline-engine/deadline-day';
import { loadOrganizationTimeZone } from '@/lib/deadline-engine/organization-time-zone';
import { AgreementSourceRecordSchema } from '@/lib/documents/agreement-source-contract';
import { verifyAdmittedAgreementSourceIn } from '@/lib/documents/agreement-target';
import { digestOf } from './engine';
import type { AgreementEditionPointer, AgreementEditionSnapshot, RuleSet } from './types';

async function rows<T>(tx: RLSTx, query: ReturnType<typeof sql>): Promise<T[]> {
  const result = await tx.execute(query) as unknown;
  return Array.isArray(result) ? result as T[] : ((result as { rows?: T[] })?.rows ?? []);
}

interface AgreementRow {
  id: string;
  cba_number: string;
  title: string;
  jurisdiction: string;
  language: string;
  employer_id: string | null;
  effective_date: Date | string;
  expiry_date: Date | string;
  document_hash: string | null;
  raw_text_digest: string | null;
  version: number;
  source_admission: unknown;
}

/** The caller supplies only an identity/version/hash expectation. Snapshot fields always come from the tenant store. */
export async function captureAgreementEditionIn(tx: RLSTx, organizationId: string, pointer: AgreementEditionPointer): Promise<AgreementEditionSnapshot> {
  const [agreement] = await rows<AgreementRow>(tx, sql`SELECT id::text, cba_number, title, jurisdiction, language, employer_id,
    effective_date, expiry_date, document_hash, CASE WHEN raw_text IS NULL THEN NULL ELSE encode(sha256(convert_to(raw_text, 'UTF8')), 'hex') END AS raw_text_digest, version, structured_data->'proceduralSource' AS source_admission, structured_data->'sourceDiscrepancy'->>'state' AS discrepancy_state FROM collective_agreements
    WHERE id = ${pointer.agreementId}::uuid AND organization_id = ${organizationId}::uuid FOR SHARE`);
  if (!agreement) throw ApiError.notFound('Agreement edition');
  if (!agreement.document_hash || !/^[a-f0-9]{64}$/.test(agreement.document_hash)) {
    throw ApiError.conflict('The agreement has no recorded content hash; source review is required.', { code: 'agreement_content_evidence_required' });
  }
  // An extraction-versus-rendering discrepancy quarantines the source: nothing is encoded from it until it is resolved.
  if ((agreement as { discrepancy_state?: string | null }).discrepancy_state === 'open') {
    throw ApiError.conflict('An extraction-versus-rendering discrepancy of this agreement source is open; resolve it before encoding rules.', { code: 'agreement_source_discrepancy_open' });
  }
  if (Number(agreement.version) !== pointer.version || agreement.document_hash !== pointer.documentHash) {
    throw ApiError.conflict('The agreement version or content hash changed; review the actual edition.', { code: 'agreement_edition_changed' });
  }
  const effectiveAt = agreement.effective_date instanceof Date ? agreement.effective_date : new Date(agreement.effective_date);
  const expiryAt = agreement.expiry_date instanceof Date ? agreement.expiry_date : new Date(agreement.expiry_date);
  if (!Number.isFinite(effectiveAt.getTime()) || !Number.isFinite(expiryAt.getTime()) || expiryAt <= effectiveAt) {
    throw ApiError.conflict('The agreement edition has invalid effective dates.', { code: 'agreement_dates_require_review' });
  }
  const admission = agreement.source_admission === null ? null : AgreementSourceRecordSchema.safeParse(agreement.source_admission);
  if (admission && (!admission.success || admission.data.contentHash !== agreement.document_hash
    || !(await verifyAdmittedAgreementSourceIn(tx, organizationId, agreement.id, admission.data)))) {
    throw ApiError.conflict('The agreement source document admission requires review.', { code: 'agreement_source_admission_unavailable' });
  }
  const { timeZone } = await loadOrganizationTimeZone(organizationId);
  const snapshot = {
    agreementId: agreement.id, version: Number(agreement.version), documentHash: agreement.document_hash,
    ...(admission?.success ? { admission: admission.data } : {}),
    number: agreement.cba_number, title: agreement.title, jurisdiction: agreement.jurisdiction, language: agreement.language,
    employerRef: agreement.employer_id, effectiveAt: effectiveAt.toISOString(), expiryAt: expiryAt.toISOString(),
    effectiveFromDay: calendarDayInZone(effectiveAt, timeZone), expiryDay: calendarDayInZone(expiryAt, timeZone), timeZone,
    rawTextDigest: agreement.raw_text_digest,
  };
  return { ...snapshot, snapshotDigest: digestOf(snapshot) };
}

export async function verifyAgreementEditionIn(tx: RLSTx, organizationId: string, edition: AgreementEditionSnapshot) {
  const actual = await captureAgreementEditionIn(tx, organizationId, edition);
  if (actual.snapshotDigest !== edition.snapshotDigest) {
    throw ApiError.conflict('Agreement source metadata changed after this rule was drafted; record and review a new rule version.', { code: 'agreement_snapshot_changed' });
  }
  return actual;
}

export async function assertCaseApplicabilityFactsIn(tx: RLSTx, organizationId: string, grievanceId: string, employerRef: string | null, caseKind: ProcedureCaseKind = 'grievance') {
  const parent = await loadProcedureParentIn(tx, organizationId, grievanceId, caseKind);
  const grievance = { cba_id: parent.agreementId, employer_id: parent.employerRef };
  if (grievance.employer_id && employerRef !== grievance.employer_id) {
    throw ApiError.conflict('The applicability employer must match the employer recorded on this grievance.', { code: 'case_employer_mismatch' });
  }
  return grievance;
}

/** Actual grievance linkage wins over supplied applicability labels. Current employment records cannot establish a past
 * bargaining group or classification, so those remain explicit human-reviewed facts instead of guessed historical values. */
export async function assertCaseAgreementEditionIn(
  tx: RLSTx, organizationId: string, grievanceId: string, ruleSet: RuleSet,
  facts: { employerRef: string | null; referenceDay: string | null; agreementId?: string | null },
  caseKind: ProcedureCaseKind = 'grievance',
) {
  const edition = ruleSet.agreementEdition;
  if (ruleSet.source.kind === 'collective_agreement' && (!edition || !edition.admission)) {
    throw ApiError.conflict('The adopted collective-agreement rule has no admitted authoritative source edition.', { code: 'agreement_edition_required' });
  }
  if (!edition) return;
  const grievance = await assertCaseApplicabilityFactsIn(tx, organizationId, grievanceId, facts.employerRef, caseKind);
  if ((caseKind === 'claim' ? facts.agreementId : grievance.cba_id) !== edition.agreementId) {
    throw ApiError.conflict('The selected procedural edition is not the agreement recorded on this grievance.', { code: 'case_agreement_mismatch' });
  }
  // If the source uses an external employer reference while the case uses an internal id, no name-based join is guessed.
  if (!grievance.employer_id && edition.employerRef && facts.employerRef !== edition.employerRef) {
    throw ApiError.conflict('The applicability employer does not match the recorded agreement party.', { code: 'agreement_employer_mismatch' });
  }
  if (!facts.referenceDay || facts.referenceDay < edition.effectiveFromDay || facts.referenceDay > edition.expiryDay) {
    throw ApiError.conflict('Applicability outside the recorded agreement edition requires explicit source review.', { code: 'agreement_reference_day_outside_edition' });
  }
  await verifyAgreementEditionIn(tx, organizationId, edition);
}
