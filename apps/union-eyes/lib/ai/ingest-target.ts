/**
 * What an AI ingest is admitted against, and the write authority it needs.
 *
 * An ingested file becomes knowledge rows that retrieval hands to a model, so it is admitted only against a named target, on the same
 * write gate a stored document of that target uses, never on membership of the organization alone:
 *   - a case (either spelling, as the document repository resolves it) needs the kernel's case read and evidence-upload decisions
 *     (requireDocumentCaseWriteIn); its rows carry the case as their source, so retrieval releases them only on the case read decision;
 *   - a collective agreement needs the agreement administration authority (requireAgreementSourceAdministratorIn: live tenant membership,
 *     the agreement in the caller's organization); its rows are agreement reference material of the organization.
 * The gate is decided before the upload is parsed and again inside the transaction that writes the rows.
 */
import { z } from 'zod';
import { ApiError } from '@/lib/api/errors';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import { requireDocumentCaseWriteIn, resolveDocumentCaseLinkIn } from '@/lib/documents/case-document-write';
import { requireAgreementSourceAdministratorIn } from '@/lib/services/cba-source-document';

export const ingestTargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.enum(['case', 'grievance']), id: z.guid() }),
  z.object({ type: z.literal('collective_agreement'), id: z.guid() }),
]);

export type IngestTarget = z.infer<typeof ingestTargetSchema>;

/** The knowledge source the rows are written under: what retrieval decides them on. */
export interface IngestKnowledgeSource {
  sourceType: 'case' | 'grievance' | 'cba';
  sourceId: string;
}

export interface IngestActor {
  organizationId: string;
  userId: string;
}

export async function requireIngestTargetWriteIn(tx: RLSTx, actor: IngestActor, target: IngestTarget): Promise<IngestKnowledgeSource> {
  if (target.type === 'collective_agreement') {
    await requireAgreementSourceAdministratorIn(tx, actor, target.id);
    return { sourceType: 'cba', sourceId: target.id };
  }
  const caseTarget = await resolveDocumentCaseLinkIn(tx, actor, { linkedEntityType: target.type, linkedEntityId: target.id });
  if (!caseTarget) throw ApiError.notFound('Case');
  await requireDocumentCaseWriteIn(tx, actor, caseTarget, [], 'upload');
  return { sourceType: caseTarget.kind === 'claim' ? 'case' : 'grievance', sourceId: caseTarget.id };
}

export function requireIngestTargetWrite(actor: IngestActor, target: IngestTarget): Promise<IngestKnowledgeSource> {
  return withRLSContext({ organizationId: actor.organizationId }, (tx) => requireIngestTargetWriteIn(tx, actor, target));
}
