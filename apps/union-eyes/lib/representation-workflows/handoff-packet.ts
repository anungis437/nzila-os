import {readFormalPersonIdentity} from '@/lib/authority/store/formal-person-source'
import {drizzleExecutor} from '@/lib/authority/store/route-adapter'
/**
 * Final-level handoff packet: the grievance's case record, timeline, deadlines with their computation evidence,
 * representation records and the documents the NAMED RECIPIENT is authorized to receive, assembled once, with a manifest
 * of SHA-256 digests, recorded (platform 0097, append-only) and audited in the same transaction.
 *
 * Redaction is decided for the recipient, never for the assembler. Each linked document is classified with the authority
 * kernel's own document classes (lib/authority/document-class.ts) and the kernel's action for that class is decided for
 * the recipient on this grievance:
 *   - third-party restricted (personal, medical, disciplinary or member PII) needs the canonical named
 *     case:read_third_party_restricted authority; legacy view-grant metadata cannot confer it;
 *   - privileged material needs case:read_privileged (a document grant never unlocks privilege);
 *   - union working and restricted records need case:read_internal.
 * A withheld document appears in the manifest by id, class and reason only: no title, file name, digest or content.
 *
 * Authority: the assembler needs case:export_sealed_evidence on the grievance; the recipient must at least be able to
 * read it (case:read) or the packet is refused. A grievance the assembler cannot read answers 404.
 */
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ApiError } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import {
  actionForClass,
  classifyDocument,
  DEFAULT_DOCUMENT_CLASS_POLICY,
  type DocumentInfoClass,
} from '@/lib/authority/document-class'
import { decideCase } from '@/lib/authority/store/route-adapter'
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context'
import type { RepresentationActor } from './service'
import { authorizePacketRecipientIn } from './packet-recipient'
import { packetDocumentsIn } from './packet-documents'

import { HANDOFF_PACKET_VERSION, sha256Of } from './packet-digest'
export { HANDOFF_PACKET_VERSION, sha256Of } from './packet-digest'

export const HandoffPacketInputSchema = z
  .object({
    recipientUserId: z.string().trim().min(1).max(200),
    handoffRecordId: z.string().uuid().nullable().default(null),
  })
  .strict()

async function queryRows<T>(tx: RLSTx, query: ReturnType<typeof sql>): Promise<T[]> {
  const result = (await tx.execute(query)) as unknown
  if (Array.isArray(result)) return result as T[]
  return ((result as { rows?: T[] })?.rows ?? []) as T[]
}

export type WithheldReason =
  | 'recipient_lacks_class_authority'
  | 'privileged_requires_kernel_authority'
  | 'class_never_released'
  | 'source_not_admitted'

export interface PacketManifest {
  version: string
  packetId: string
  grievanceId: string
  handoffRecordId: string | null
  recipientUserId: string
  assembledBy: string
  contentPolicy: {
    mode: 'internal' | 'limited'
    artifact: 'admitted_document_reference_manifest'
    recipientCanReadInternal: boolean
    purpose: 'final_level_handoff' | 'recipient_snapshot'
  }
  recipientPermissions: {
    canReadCase: true
    canReadInternal: boolean
    canReadThirdPartyRestricted: boolean
    canReadPrivileged: boolean
  }
  documentClassPolicy: { version: string; approvedBy: string | null }
  sections: Array<{ name: string; count: number; sha256: string }>
  documents: {
    included: Array<{
      documentId: string
      class: DocumentInfoClass
      basis: 'kernel' | 'document_grant'
      contentSha256: string
      versionId: string
      versionNo: number
      storageKeySha256: string
      admission: string
    }>
    withheld: Array<{
      documentId: string
      class: DocumentInfoClass
      reason: WithheldReason
      requiredAuthority: string | null
    }>
  }
  packetSha256: string
}

async function allowed(
  tx: RLSTx,
  organizationId: string,
  userId: string,
  caseId: string,
  action: string,
) {
  const decision = await decideCase(tx, { userId, organizationId, caseId, action } as Parameters<
    typeof decideCase
  >[1])
  return decision.effect === 'allow'
}

export async function assembleHandoffPacket(
  actor: RepresentationActor,
  grievanceId: string,
  input: z.infer<typeof HandoffPacketInputSchema>,
) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const { packetId, manifest } = await buildHandoffPacketIn(tx, actor, grievanceId, input)
    return { packetId, manifest }
  })
}

/** Same constructor for storage and sign-off source comparison. Preview performs no packet/audit writes. */
export async function buildHandoffPacketIn(
  tx: RLSTx,
  actor: RepresentationActor,
  grievanceId: string,
  input: z.infer<typeof HandoffPacketInputSchema>,
  previewPacketId?: string,
) {
    const org = actor.organizationId
    let recipient: Awaited<ReturnType<typeof authorizePacketRecipientIn>>
    try {
      recipient = await authorizePacketRecipientIn(tx, actor, grievanceId, input.recipientUserId)
    } catch (error) {
      if (error instanceof ApiError && error.details?.refused)
        await persistAtomicAudit(
          tx,
          {
            organizationId: org,
            userId: actor.userId,
            action: 'grievance_handoff_packet.assemble',
            resourceType: 'grievances',
            resourceId: grievanceId,
            details: { refused: error.details.refused, recipientUserId: input.recipientUserId },
          },
          'failure',
        )
      throw error
    }
    const [grievance] = await queryRows<Record<string, unknown>>(
      tx,
      sql`SELECT id::text, grievance_number, type::text AS type, status::text AS status,
        priority::text AS priority, step::text AS step, title, description, incident_date, filed_date, employer_id::text AS employer_id, cba_id::text AS cba_id
      FROM grievances WHERE id = ${grievanceId}::uuid AND organization_id = ${org}::uuid`,
    )
    if (!grievance) throw ApiError.notFound('Grievance')
    const personIdentity=await readFormalPersonIdentity(drizzleExecutor(tx),org,grievanceId)
    // Absence preserves the historical serialized payload exactly. A later source-bound
    // final correction changes only new previews; old packets/signatures remain immutable.
    const identityProvenance=personIdentity.identityLineageSha256
      ? {identityLineageSha256:personIdentity.identityLineageSha256}:{}


    if (input.handoffRecordId && !recipient.permissions.canReadInternal)
      throw ApiError.forbidden(
        'A final-level handoff packet requires a recipient authorized for the internal case file.',
      )
    if (input.handoffRecordId) {
      const [handoff] = await queryRows<{ id: string }>(
        tx,
        sql`SELECT id::text FROM grievance_representation_records
        WHERE id = ${input.handoffRecordId}::uuid AND grievance_id = ${grievanceId}::uuid AND organization_id = ${org}::uuid AND record_kind = 'final_level_handoff'`,
      )
      if (!handoff) throw ApiError.notFound('Final-level handoff record')
    }

    const timeline = await queryRows<Record<string, unknown>>(
      tx,
      sql`SELECT id::text, event_type::text AS event_type, created_at
      FROM grievance_events WHERE grievance_id = ${grievanceId}::uuid ORDER BY created_at, id`,
    )
    const deadlines = await queryRows<Record<string, unknown>>(
      tx,
      sql`SELECT id::text, deadline_type, due_date, status, confirmation_status,
        calculated_due_date, calculation_provenance FROM grievance_deadlines WHERE grievance_id = ${grievanceId}::uuid ORDER BY due_date, id`,
    )
    const records = await queryRows<Record<string, unknown>>(
      tx,
      sql`SELECT id::text, record_kind, parent_record_id::text AS parent_record_id, actor_office,
        payload, recorded_by, recorded_at FROM grievance_representation_records
      WHERE grievance_id = ${grievanceId}::uuid AND organization_id = ${org}::uuid
      AND record_kind NOT IN ('packet_executive_attestation','packet_recipient_receipt') ORDER BY recorded_at, id`,
    )
    const documents = await packetDocumentsIn(tx, {
      organizationId: org,
      caseId: grievanceId,
      governedFormalMirror: recipient.parent.governedFormalMirror,
    })
    const policy = DEFAULT_DOCUMENT_CLASS_POLICY
    const included: PacketManifest['documents']['included'] = []
    const withheld: PacketManifest['documents']['withheld'] = []
    const includedDocuments: Array<Record<string, unknown>> = []
    for (const doc of documents) {
      const cls = classifyDocument(
        {
          uploadedBy: doc.ownSubmissionPrincipal,
          label: doc.privacy_label,
          containsLegalPrivilege: doc.contains_legal_privilege,
          thirdPartySensitive: doc.third_party_sensitive,
        },
        input.recipientUserId,
        policy,
      )
      const action = actionForClass(cls)
      let basis: 'kernel' | null = null
      if (doc.source && action && (await recipient.mayReceiveDocument(cls, doc.id)))
        basis = 'kernel'
      if (basis && doc.source) {
        included.push({ documentId: doc.id, class: cls, basis, ...doc.source })
        includedDocuments.push({
          id: doc.id,
          title: doc.title,
          name: doc.name,
          mimeType: doc.mime_type,
          ...doc.source,
          class: cls,
        })
      } else {
        withheld.push({
          documentId: doc.id,
          class: cls,
          reason: !doc.source
            ? 'source_not_admitted'
            : action === null
              ? 'class_never_released'
              : cls === 'privileged'
                ? 'privileged_requires_kernel_authority'
                : 'recipient_lacks_class_authority',
          requiredAuthority: action,
        })
      }
    }

    const contentPolicy = {
      mode: recipient.permissions.canReadInternal ? ('internal' as const) : ('limited' as const),
      artifact: 'admitted_document_reference_manifest' as const,
      recipientCanReadInternal: recipient.permissions.canReadInternal,
      purpose: input.handoffRecordId
        ? ('final_level_handoff' as const)
        : ('recipient_snapshot' as const),
    }
    const content = {
      caseRecord: recipient.permissions.canReadInternal
        ? {...grievance,...identityProvenance}
        : {
            ...identityProvenance,
            id: grievance.id,
            grievance_number: grievance.grievance_number,
            type: grievance.type,
            status: grievance.status,
          },
      timeline: recipient.permissions.canReadInternal ? timeline : [],
      deadlines: recipient.permissions.canReadInternal ? deadlines : [],
      representationRecords: recipient.permissions.canReadInternal ? records : [],
      documents: includedDocuments,
    }
    const sections = Object.entries(content).map(([name, value]) => ({
      name,
      count: Array.isArray(value) ? value.length : 1,
      sha256: sha256Of(value),
    }))
    const [{ id: packetId }] = previewPacketId ? [{ id: z.string().uuid().parse(previewPacketId) }] : await queryRows<{ id: string }>(
      tx,
      sql`SELECT gen_random_uuid()::text AS id`,
    )
    const body: Omit<PacketManifest, 'packetSha256'> = {
      version: HANDOFF_PACKET_VERSION,
      packetId,
      grievanceId,
      handoffRecordId: input.handoffRecordId,
      recipientUserId: input.recipientUserId,
      assembledBy: actor.userId,
      contentPolicy,
      recipientPermissions: recipient.permissions,
      documentClassPolicy: { version: policy.version, approvedBy: policy.approvedBy },
      sections,
      documents: { included, withheld },
    }
    const manifest: PacketManifest = {
      ...body,
      packetSha256: sha256Of({ manifest: body, content }),
    }

    if (!previewPacketId) {
    await tx.execute(sql`INSERT INTO grievance_handoff_packets
      (id, organization_id, grievance_id, handoff_record_id, recipient_user_id, assembled_by, manifest, content, packet_sha256, included_documents, withheld_documents)
      VALUES (${packetId}::uuid, ${org}::uuid, ${grievanceId}::uuid, ${input.handoffRecordId}::uuid, ${input.recipientUserId}, ${actor.userId},
        ${JSON.stringify(manifest)}::jsonb, ${JSON.stringify(content)}::jsonb, ${manifest.packetSha256}, ${included.length}, ${withheld.length})`)
    await persistAtomicAudit(tx, {
      organizationId: org,
      userId: actor.userId,
      action: 'grievance_handoff_packet.assemble',
      resourceType: 'grievance_handoff_packets',
      resourceId: packetId,
      details: {
        grievanceId,
        recipientUserId: input.recipientUserId,
        packetSha256: manifest.packetSha256,
        included: included.length,
        withheld: withheld.length,
      },
    })
    }
    return { packetId, manifest, content }
}

/** Packets of a grievance (manifests only). The assembler-side read needs case:read_internal. */
export async function listHandoffPackets(actor: RepresentationActor, grievanceId: string) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const [found] = await queryRows<{ id: string }>(
      tx,
      sql`SELECT id::text FROM grievances WHERE id = ${grievanceId}::uuid AND organization_id = ${actor.organizationId}::uuid`,
    )
    if (
      !found ||
      !(await allowed(tx, actor.organizationId, actor.userId, grievanceId, 'case:read'))
    )
      throw ApiError.notFound('Grievance')
    if (!(await allowed(tx, actor.organizationId, actor.userId, grievanceId, 'case:read_internal')))
      throw ApiError.forbidden('This action is not permitted for this grievance.')
    return queryRows<Record<string, unknown>>(
      tx,
      sql`SELECT source.* FROM jsonb_to_recordset(public.ue_handoff_packet_metadata_v1(${actor.organizationId}::uuid,${grievanceId}::uuid))
      AS source(id text,recipient_user_id text,assembled_by text,assembled_at timestamptz,packet_sha256 text,included_documents integer,withheld_documents integer,manifest jsonb)
      ORDER BY source.assembled_at DESC,source.id`,
    )
  })
}
