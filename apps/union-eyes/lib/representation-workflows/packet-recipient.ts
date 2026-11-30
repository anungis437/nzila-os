/** Packet-purpose recipient eligibility. This never authenticates or decides an HTTP request as the recipient.
 * The actual session actor must first hold sealed-export authority on the exact formal source. Recipient standing
 * is then evaluated from canonical facts by the unchanged pure kernel, under the same source/principal locks.
 * No alternate-principal general action API, session mutation or caller-supplied facts are exposed.
 */
import type { RLSTx } from '@/lib/db/with-rls-context'
import { ApiError, ErrorCode } from '@/lib/api/errors'
import { decideCase, drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import { loadAuthorityFacts } from '@/lib/authority/store/facts'
import { assertAuthorityReadLock, lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { loadCase } from '@/lib/authority/store/resources'
import { decide } from '@/lib/authority/kernel'
import { isPrincipalId, sessionActor, AuthorityStoreError } from '@/lib/authority/store/executor'
import type { Action, AuthorityRequest } from '@/lib/authority/ontology'
import { actionForClass, type DocumentInfoClass } from '@/lib/authority/document-class'
import { loadProcedureParentIn } from '@/lib/procedural-rules/case-source'
import type { RepresentationActor } from './service'

function refuse(code: string, message: string): never {
  throw new ApiError(ErrorCode.FORBIDDEN, message, { refused: code })
}

export async function authorizePacketRecipientIn(
  tx: RLSTx,
  actor: RepresentationActor,
  caseId: string,
  recipientUserId: string,
) {
  const exec = drizzleExecutor(tx)
  if (!isPrincipalId(recipientUserId))
    throw ApiError.badRequest('A canonical recipient identity is required.')
  if ((await sessionActor(exec)) !== actor.userId)
    throw ApiError.forbidden('The packet actor is not the authenticated principal.')
  // Census grants nothing. The principal locks serialize delegation/standing writers; the second census refuses
  // a newly observed principal rather than taking a late principal lock after a resource/physical-parent lock.
  const census = async () =>
    (
      await exec.query<{ delegator_user_id: string }>(
        `SELECT DISTINCT delegator_user_id
    FROM public.ue_authority_delegations WHERE organization_id=$1::uuid AND delegate_user_id=ANY($2::text[])
      AND status='active' AND revoked_at IS NULL`,
        [actor.organizationId, [actor.userId, recipientUserId]],
      )
    ).rows.map((r) => r.delegator_user_id)
  const related = [recipientUserId, ...(await census())]
  const documentCensus = async () =>
    (
      await exec.query<{ document_id: string }>(
        `SELECT DISTINCT l.document_id::text
    FROM public.document_links l WHERE l.organization_id=$1::uuid AND l.linked_entity_id=$2::uuid
      AND l.linked_entity_type::text IN('grievance','case') ORDER BY l.document_id::text`,
        [actor.organizationId, caseId],
      )
    ).rows.map((r) => r.document_id)
  const documentIds = await documentCensus()
  await lockAuthorityReadSet(exec, {
    principalUserId: actor.userId,
    organizationId: actor.organizationId,
    resourceIds: [caseId, ...documentIds],
    relatedPrincipalIds: related,
  })
  if (
    (await census()).some((id) => !related.includes(id)) ||
    (await documentCensus()).some((id) => !documentIds.includes(id))
  )
    throw new AuthorityStoreError(
      'PRECONDITION',
      'Recipient authority or case documents changed during packet planning; reload before assembling.',
    )
  if ((await decideCase(tx, { ...actor, caseId, action: 'case:read' })).effect !== 'allow')
    throw ApiError.notFound('Grievance')
  if (
    (await decideCase(tx, { ...actor, caseId, action: 'case:export_sealed_evidence' })).effect !==
    'allow'
  )
    refuse(
      'assembler_lacks_export_authority',
      'Assembling a handoff packet needs export authority on this grievance.',
    )
  if (recipientUserId === actor.userId)
    refuse(
      'recipient_is_assembler',
      'The recipient of a handoff packet must be someone other than the assembler.',
    )
  const parent = await loadProcedureParentIn(tx, actor.organizationId, caseId, 'grievance', true)
  const request: AuthorityRequest = {
    principalUserId: recipientUserId,
    organizationId: actor.organizationId,
    resource: { type: 'case', id: caseId, organizationId: actor.organizationId },
    action: 'case:read',
  }
  const now = new Date()
  // authenticated is ONLY the pure-kernel identity-standing eligibility marker in this bounded delivery purpose.
  // It is not evidence that the named person has authenticated this request; actor/session binding above is unchanged.
  const facts = await loadAuthorityFacts(exec, activeMembershipSource, {
    organizationId: actor.organizationId,
    principalUserId: recipientUserId,
    resource: request.resource,
    authenticated: true,
    now,
  })
  const loaded = await loadCase(exec, request, now)
  const currentFacts = {
    ...facts,
    relationships: [
      ...facts.relationships,
      ...(loaded?.relationships ?? []).filter((r) => r.principalUserId === recipientUserId),
    ],
  }
  const may = (action: Action) =>
    decide({ ...request, action }, currentFacts, loaded?.resource, new Date()).effect === 'allow'
  await assertAuthorityReadLock(exec)
  if (!may('case:read'))
    refuse('recipient_not_authorized', 'The recipient has no authority to receive this grievance.')
  return {
    parent,
    permissions: {
      canReadCase: true as const,
      canReadInternal: may('case:read_internal'),
      canReadThirdPartyRestricted: may('case:read_third_party_restricted'),
      canReadPrivileged: may('case:read_privileged'),
    },
    async mayReceiveDocument(
      documentClass: DocumentInfoClass,
      documentId: string,
    ): Promise<boolean> {
      await assertAuthorityReadLock(exec)
      const action = actionForClass(documentClass)
      if (!action) return false
      if (action !== 'case:read_own_submission') return may(action)
      // Own-submission authority is document-specific and comes from the immutable admitted original source.
      const ownRequest = { ...request, action, documentId }
      const own = await loadCase(exec, ownRequest, new Date())
      return decide(ownRequest, currentFacts, own?.resource, new Date()).effect === 'allow'
    },
  }
}
