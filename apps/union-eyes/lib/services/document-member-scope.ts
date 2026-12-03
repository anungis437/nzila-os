import { isCaseDocumentLinkType, isDocumentLinkWellFormed } from '@/lib/documents/case-link'
import { isDocumentVisibleByPolicy, toGovernanceLabel, type GovernancePrivacyLabel } from '@/lib/services/document-governance-service'

/**
 * Document context for everything that is not decided by a case.
 *
 * Case documents (either case-link spelling, or a non-case label whose identifier names a case) are decided by the
 * canonical kernel; a representative role, an uploader or a grant never opens one here.
 *
 * Organization-level documents (unlinked, `policy_library`, `template_library`, `collective_agreement`, `other`): the
 * link names an organization collection, never a person or a case, so it can only narrow, never widen, what the
 * unlinked rule allows. Open to a representative (steward or above), an explicit document grant holder, the uploader,
 * and every member when shared with all members (`public_internal`).
 *
 * Member-personal documents (`member`): personal information about one member. Open to the subject member (the
 * caller is the active member the link names), the uploader and an explicit document grant holder. Neither a
 * representative role nor a `public_internal` label opens another member's personal record.
 */
export function hasDocumentContextAccess(input: {
  /** Representative-level role. Eligibility for organization-level documents only. */
  isStaff: boolean
  canViewCase: boolean
  hasExplicitGrant: boolean
  /** Semantic type after resolving a legacy non-case label that names a case. */
  linkedEntityType: string | null | undefined
  linkedEntityId: string | null | undefined
  /** The caller is the active member every `member` link names (server-resolved, never read from a request). */
  memberSubject?: boolean
  privacyLabel: string | null | undefined
  uploadedBy: string | null | undefined
  userId: string
}): boolean {
  if (!isDocumentLinkWellFormed(input.linkedEntityType, input.linkedEntityId)) return false
  if (isCaseDocumentLinkType(input.linkedEntityType)) return input.canViewCase
  const uploader = Boolean(input.uploadedBy) && input.uploadedBy === input.userId
  if (input.linkedEntityType === 'member') return input.hasExplicitGrant || uploader || input.memberSubject === true
  if (input.isStaff || input.hasExplicitGrant) return true
  if (input.privacyLabel === 'public_internal') return true
  return uploader
}

/**
 * The complete read decision for a document no case governs: the context above, then the label policy.
 *
 * Restricted working files (`lro_confidential`) are read by a named grant holder or the document's custodian (its
 * uploader, or for a member-personal record the subject member): there is no handling representative outside a case.
 * Privileged material (`privileged`, `highly_sensitive`) needs a named grant: authorship never opens privilege, as in
 * the kernel's classification (document-class.ts).
 */
export function isNonCaseDocumentVisible(input: {
  isStaff: boolean
  hasExplicitGrant: boolean
  /** Every stored link of the document; none of them names a case. */
  links: ReadonlyArray<{ linkedEntityType: string | null; linkedEntityId: string | null }>
  memberSubject?: boolean
  privacyLabel: string | null | undefined
  uploadedBy: string | null | undefined
  userId: string
}): boolean {
  const stored = input.links.length ? input.links : [{ linkedEntityType: null, linkedEntityId: null }]
  if (stored.some((link) => !isDocumentLinkWellFormed(link.linkedEntityType, link.linkedEntityId) || isCaseDocumentLinkType(link.linkedEntityType))) return false
  // A document that is personal to a member under any link is that member's record, whatever else it is filed under.
  const member = stored.find((link) => link.linkedEntityType === 'member')
  const links = member ? [member] : stored
  const custodian = (Boolean(input.uploadedBy) && input.uploadedBy === input.userId) || (Boolean(member) && input.memberSubject === true)
  return links.every((link) => isDocumentVisibleByPolicy(toGovernanceLabel({ privacyLabel: (input.privacyLabel ?? undefined) as GovernancePrivacyLabel | undefined }), {
    isOrgMember: true,
    isPrimaryOwner: false,
    hasCaseAccess: hasDocumentContextAccess({
      isStaff: input.isStaff, canViewCase: false, hasExplicitGrant: input.hasExplicitGrant,
      linkedEntityType: link.linkedEntityType, linkedEntityId: link.linkedEntityId,
      memberSubject: input.memberSubject,
      privacyLabel: input.privacyLabel, uploadedBy: input.uploadedBy, userId: input.userId,
    }),
    canViewPrivateDocuments: input.hasExplicitGrant || custodian,
    hasExplicitDocumentGrant: input.hasExplicitGrant,
  }))
}
