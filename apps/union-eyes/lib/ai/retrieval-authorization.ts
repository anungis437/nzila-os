/**
 * Per-resource authorization for what AI retrieval may hand to a model.
 *
 * Every retrieved knowledge row is decided for the actual caller, one resource at a time, before its text can
 * enter a prompt or a citation. A role title is never the decision:
 *   - a row made from a case is released only on the authority kernel's case read decision for this caller
 *     (getEffectiveCaseAccess: governed relationships, expiry and revocation, no seniority or office);
 *   - a row made from a stored document is released only on the document policy for this caller
 *     (authorizeDocumentsForActor: privacy label, case access, explicit live grant);
 *   - a row made from an exit interview has already been limited in SQL to the caller's consented levels;
 *   - a row from organization reference material (agreements, policy, law, manuals) is released to members of the
 *     organization the search is bound to;
 *   - any other source type (including 'ai_ingest', rows once ingested without an admitted target; an ingest is now
 *     written under its case or agreement, lib/ai/ingest-target.ts), a missing source id, a lookup failure or a row of
 *     another organization is excluded.
 *
 * Decisions are made on every call. Nothing is cached, so a revoked relationship or grant takes effect on the
 * next request.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { documentLinks, documents } from '@/db/schema/documents-schema';
import { getEffectiveCaseAccess } from '@/lib/services/case-access-service';
import { authorizeDocumentsForActor } from '@/lib/services/document-authorization-service';
import { logger } from '@/lib/logger';

export interface RetrievalCandidate {
  id: string;
  organizationId: string;
  sourceType: string | null;
  sourceId: string | null;
}

export type RetrievalDecisionReason =
  | 'case_read_authorized'
  | 'document_authorized'
  | 'interview_consent_level'
  | 'organization_reference'
  | 'foreign_organization'
  | 'case_read_denied'
  | 'document_denied'
  | 'source_missing'
  | 'source_type_unrecognized'
  | 'decision_failed';

export interface RetrievalDecision<T extends RetrievalCandidate> {
  item: T;
  allowed: boolean;
  reason: RetrievalDecisionReason;
}

/** Organization reference material: not about any one member or case. */
export const REFERENCE_SOURCE_TYPES: ReadonlySet<string> = new Set(['manual', 'cba', 'policy', 'law']);
const CASE_SOURCE_TYPES: ReadonlySet<string> = new Set(['grievance', 'case']);
const DOCUMENT_SOURCE_TYPES: ReadonlySet<string> = new Set(['document']);
/** Filtered in SQL by knowledgeBaseSourceCondition before it reaches this module. */
const INTERVIEW_SOURCE_TYPE = 'exit_interview';

async function decideCases(organizationId: string, userId: string, caseIds: string[]): Promise<Map<string, boolean>> {
  const verdicts = new Map<string, boolean>();
  for (const caseId of new Set(caseIds)) {
    try {
      const access = await getEffectiveCaseAccess({ organizationId, grievanceId: caseId, userId });
      verdicts.set(caseId, access.canViewCase === true);
    } catch (error) {
      logger.warn('[ai-retrieval] case decision failed; excluding', { error: error instanceof Error ? error.message : String(error) });
      verdicts.set(caseId, false);
    }
  }
  return verdicts;
}

async function decideDocuments(organizationId: string, userId: string, documentIds: string[]): Promise<Map<string, boolean>> {
  const verdicts = new Map<string, boolean>();
  const ids = [...new Set(documentIds)];
  if (ids.length === 0) return verdicts;
  try {
    const rows = await withRLSContext({ organizationId }, (tx) =>
      tx
        .select({
          id: documents.id,
          privacyLabel: documents.privacyLabel,
          linkedEntityType: documentLinks.linkedEntityType,
          linkedEntityId: documentLinks.linkedEntityId,
        })
        .from(documents)
        .leftJoin(documentLinks, eq(documentLinks.documentId, documents.id))
        .where(and(inArray(documents.id, ids), eq(documents.organizationId, organizationId), sql`${documents.deletedAt} IS NULL`)),
    );
    // A document with several links is released only if every link's decision allows it.
    const decided = await authorizeDocumentsForActor({ organizationId, actor: { userId }, documents: rows });
    for (const { document, allowed } of decided) {
      verdicts.set(document.id, (verdicts.get(document.id) ?? true) && allowed);
    }
  } catch (error) {
    logger.warn('[ai-retrieval] document decision failed; excluding', { error: error instanceof Error ? error.message : String(error) });
  }
  return verdicts;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One decision per candidate, in the candidates' order. */
export async function decideRetrievedKnowledge<T extends RetrievalCandidate>(params: {
  organizationId: string;
  userId: string;
  candidates: readonly T[];
}): Promise<RetrievalDecision<T>[]> {
  const { organizationId, userId, candidates } = params;
  const sourceType = (c: T) => (c.sourceType ?? '').trim().toLowerCase();
  const caseIds = candidates.filter((c) => CASE_SOURCE_TYPES.has(sourceType(c)) && c.sourceId && UUID.test(c.sourceId)).map((c) => c.sourceId as string);
  const documentIds = candidates.filter((c) => DOCUMENT_SOURCE_TYPES.has(sourceType(c)) && c.sourceId && UUID.test(c.sourceId)).map((c) => c.sourceId as string);
  const [cases, docs] = await Promise.all([
    decideCases(organizationId, userId, caseIds),
    decideDocuments(organizationId, userId, documentIds),
  ]);

  return candidates.map((item): RetrievalDecision<T> => {
    if (item.organizationId !== organizationId) return { item, allowed: false, reason: 'foreign_organization' };
    const type = sourceType(item);
    if (REFERENCE_SOURCE_TYPES.has(type)) return { item, allowed: true, reason: 'organization_reference' };
    if (type === INTERVIEW_SOURCE_TYPE) return { item, allowed: true, reason: 'interview_consent_level' };
    if (CASE_SOURCE_TYPES.has(type) || DOCUMENT_SOURCE_TYPES.has(type)) {
      if (!item.sourceId || !UUID.test(item.sourceId)) return { item, allowed: false, reason: 'source_missing' };
      if (CASE_SOURCE_TYPES.has(type)) {
        return cases.get(item.sourceId) ? { item, allowed: true, reason: 'case_read_authorized' } : { item, allowed: false, reason: 'case_read_denied' };
      }
      return docs.get(item.sourceId) ? { item, allowed: true, reason: 'document_authorized' } : { item, allowed: false, reason: 'document_denied' };
    }
    return { item, allowed: false, reason: 'source_type_unrecognized' };
  });
}

/** The candidates the caller may have read to a model, in their original order. */
export async function filterRetrievedKnowledge<T extends RetrievalCandidate>(params: {
  organizationId: string;
  userId: string;
  candidates: readonly T[];
}): Promise<T[]> {
  const decisions = await decideRetrievedKnowledge(params);
  const excluded = decisions.filter((d) => !d.allowed);
  if (excluded.length > 0) {
    logger.info('[ai-retrieval] excluded retrieved records the caller may not read', {
      excluded: excluded.length,
      reasons: [...new Set(excluded.map((d) => d.reason))],
    });
  }
  return decisions.filter((d) => d.allowed).map((d) => d.item);
}
