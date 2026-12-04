/**
 * Restricted-class withholding: the one decision that says whether a classified case document may leave the system
 * in an artifact prepared for a named reader, and how a withheld document is recorded.
 *
 * "Restricted" is not defined here. The class comes from the authority kernel's document classification
 * (lib/authority/document-class.ts) over the canonical document facts: documents.privacy_label under the policy in
 * force, the legal-privilege flag, and the medical / disciplinary / member-PII flags (third-party sensitive). Each class
 * maps to exactly one kernel action, and the reader must hold that action:
 *   - third-party restricted (personal, medical, disciplinary or member PII) needs case:read_third_party_restricted;
 *   - privileged material needs case:read_privileged;
 *   - union working and restricted records need case:read_internal;
 *   - counsel-controlled material is never released.
 * A withheld document is recorded by id, class, reason and required authority only: never a title, file name, digest
 * or content. Handoff packets, the case evidence export and the tenant-exit selected-case capture share this decision.
 */
import {
  actionForClass,
  classifyDocument,
  DEFAULT_DOCUMENT_CLASS_POLICY,
  type DocumentClassPolicy,
  type DocumentInfoClass,
} from '@/lib/authority/document-class'
import type { Action } from '@/lib/authority/ontology'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { decideCase, drizzleExecutor, kernelDeps } from '@/lib/authority/store/route-adapter'
import { enforceAuthority } from '@/lib/authority/store/enforce'

export type WithheldReason =
  | 'recipient_lacks_class_authority'
  | 'privileged_requires_kernel_authority'
  | 'class_never_released'
  | 'source_not_admitted'

export interface WithheldDocument {
  documentId: string
  class: DocumentInfoClass
  reason: WithheldReason
  requiredAuthority: string | null
}

export interface ClassifiedDocumentSubject {
  id: string
  /** The principal the document is a submission of, as far as the caller's canonical source proves it; else null. */
  submittedBy: string | null
  /** documents.privacy_label; null when absent (treated by the policy as the union's working file). */
  privacyLabel: string | null
  containsLegalPrivilege: boolean
  /** Medical, disciplinary or member-PII flags. */
  thirdPartySensitive: boolean
  /** False when the document has no admitted canonical source: it is then always withheld. */
  admitted: boolean
}

/** Whether the reader holds the kernel authority for a class on one document of the case. */
export type ClassAuthority = (documentClass: DocumentInfoClass, documentId: string) => Promise<boolean>

export type ClassReleaseDecision =
  | { released: true; documentId: string; class: DocumentInfoClass; requiredAuthority: Action }
  | { released: false; withheld: WithheldDocument }

export async function decideRestrictedClassRelease(
  subject: ClassifiedDocumentSubject,
  readerUserId: string,
  mayRead: ClassAuthority,
  policy: DocumentClassPolicy = DEFAULT_DOCUMENT_CLASS_POLICY,
): Promise<ClassReleaseDecision> {
  const cls = classifyDocument(
    {
      uploadedBy: subject.submittedBy,
      label: subject.privacyLabel,
      containsLegalPrivilege: subject.containsLegalPrivilege,
      thirdPartySensitive: subject.thirdPartySensitive,
    },
    readerUserId,
    policy,
  )
  const action = actionForClass(cls)
  // Authority is asked only for an admitted document of a releasable class, so a refusal never costs a decision.
  if (subject.admitted && action && (await mayRead(cls, subject.id)))
    return { released: true, documentId: subject.id, class: cls, requiredAuthority: action }
  return {
    released: false,
    withheld: {
      documentId: subject.id,
      class: cls,
      reason: !subject.admitted
        ? 'source_not_admitted'
        : action === null
          ? 'class_never_released'
          : cls === 'privileged'
            ? 'privileged_requires_kernel_authority'
            : 'recipient_lacks_class_authority',
      requiredAuthority: action,
    },
  }
}

/**
 * Class authority of the CURRENT session principal on one case, decided afresh by the kernel. Case-level class actions
 * are decided once per action; own-submission authority is document-specific and the kernel loader verifies authorship.
 */
export function sessionClassAuthority(
  tx: RLSTx,
  who: { userId: string; organizationId: string },
  caseId: string,
): ClassAuthority {
  const decided = new Map<Action, Promise<boolean>>()
  return async (documentClass, documentId) => {
    const action = actionForClass(documentClass)
    if (!action) return false
    if (action === 'case:read_own_submission') {
      const decision = await enforceAuthority(
        drizzleExecutor(tx),
        kernelDeps,
        {
          principalUserId: who.userId,
          organizationId: who.organizationId,
          action,
          resource: { type: 'case', id: caseId, organizationId: who.organizationId },
          documentId,
        },
        { authenticated: true },
      )
      return decision.effect === 'allow'
    }
    let pending = decided.get(action)
    if (!pending) {
      pending = decideCase(tx, { ...who, caseId, action }).then((d) => d.effect === 'allow')
      decided.set(action, pending)
    }
    return pending
  }
}

export interface ClassWithholdingRecord {
  documentClassPolicy: { version: string; approvedBy: string | null }
  included: Array<{ documentId: string; class: DocumentInfoClass }>
  withheld: WithheldDocument[]
}

interface DocumentClassFactsRow {
  id: string
  uploaded_by: string | null
  privacy_label: string | null
  contains_legal_privilege: boolean
  third_party_sensitive: boolean
}

/** Canonical class facts of active documents linked to one claim case. Unlinked or inactive ids are absent. */
async function readLinkedDocumentClassFactsIn(
  tx: RLSTx,
  organizationId: string,
  caseId: string,
  documentIds: readonly string[],
) {
  if (!documentIds.length) return new Map<string, DocumentClassFactsRow>()
  const { rows } = await drizzleExecutor(tx).query<DocumentClassFactsRow>(
    `SELECT DISTINCT d.id::text AS id,d.uploaded_by,d.privacy_label::text AS privacy_label,
    COALESCE(d.contains_legal_privilege,false) AS contains_legal_privilege,
    (COALESCE(d.contains_medical_sensitive,false) OR COALESCE(d.medical_sensitive,false) OR COALESCE(d.disciplinary_sensitive,false) OR COALESCE(d.member_pii,false)) AS third_party_sensitive
    FROM public.documents d JOIN public.document_links l ON l.organization_id=d.organization_id AND l.document_id=d.id
    WHERE d.organization_id=$1::uuid AND d.id::text=ANY($3::text[]) AND d.status='active' AND d.deleted_at IS NULL
      AND l.linked_entity_type::text='case' AND l.linked_entity_id=$2::uuid`,
    [organizationId, caseId, [...documentIds]],
  )
  return new Map(rows.map((row) => [row.id, row]))
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Applies the class decision to a claim's attachment list for the reader. An attachment that names an admitted
 * document is classified from that document's canonical facts; one that names an id not linked to this case is
 * withheld as not admitted. A legacy attachment without a document carries no privacy label, so it is the union's
 * working file (the policy default) and needs case:read_internal; it is recorded as `legacy-attachment:<index>`.
 */
export async function withholdCaseAttachmentsIn(
  tx: RLSTx,
  reader: { userId: string; organizationId: string },
  caseId: string,
  attachments: unknown,
  mayRead: ClassAuthority = sessionClassAuthority(tx, reader, caseId),
  policy: DocumentClassPolicy = DEFAULT_DOCUMENT_CLASS_POLICY,
): Promise<{ attachments: unknown; record: ClassWithholdingRecord }> {
  const record: ClassWithholdingRecord = {
    documentClassPolicy: { version: policy.version, approvedBy: policy.approvedBy },
    included: [],
    withheld: [],
  }
  if (!Array.isArray(attachments)) return { attachments, record }
  const documentIdOf = (item: unknown) =>
    item && typeof item === 'object' && 'documentId' in item && typeof item.documentId === 'string'
      ? item.documentId
      : null
  const referenced = attachments.map(documentIdOf).filter((id): id is string => !!id && UUID.test(id))
  const facts = await readLinkedDocumentClassFactsIn(tx, reader.organizationId, caseId, [...new Set(referenced)])
  const kept: unknown[] = []
  for (const [index, item] of attachments.entries()) {
    const documentId = documentIdOf(item)
    const fact = documentId ? facts.get(documentId) : undefined
    const subject: ClassifiedDocumentSubject = documentId
      ? {
          id: documentId,
          submittedBy: fact?.uploaded_by ?? null,
          privacyLabel: fact?.privacy_label ?? null,
          containsLegalPrivilege: fact?.contains_legal_privilege === true,
          thirdPartySensitive: fact?.third_party_sensitive === true,
          admitted: !!fact,
        }
      : {
          id: `legacy-attachment:${index}`,
          submittedBy: null,
          privacyLabel: null,
          containsLegalPrivilege: false,
          thirdPartySensitive: false,
          admitted: true,
        }
    const decision = await decideRestrictedClassRelease(subject, reader.userId, mayRead, policy)
    if (decision.released) {
      kept.push(item)
      record.included.push({ documentId: decision.documentId, class: decision.class })
    } else record.withheld.push(decision.withheld)
  }
  return { attachments: kept, record }
}
