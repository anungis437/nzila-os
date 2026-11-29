/**
 * Final-level handoff packet: the grievance's case record, timeline, deadlines with their computation evidence,
 * representation records and the documents the NAMED RECIPIENT is authorized to receive, assembled once, with a manifest
 * of SHA-256 digests, recorded (platform 0097, append-only) and audited in the same transaction.
 *
 * Redaction is decided for the recipient, never for the assembler. Each linked document is classified with the authority
 * kernel's own document classes (lib/authority/document-class.ts) and the kernel's action for that class is decided for
 * the recipient on this grievance:
 *   - third-party restricted (personal, medical, disciplinary or member PII) needs case:read_third_party_restricted, or an
 *     active, unrevoked, unexpired view grant on that document for the recipient;
 *   - privileged material needs case:read_privileged (a document grant never unlocks privilege);
 *   - union working and restricted records need case:read_internal.
 * A withheld document appears in the manifest by id, class and reason only: no title, file name, digest or content.
 *
 * Authority: the assembler needs case:export_sealed_evidence on the grievance; the recipient must at least be able to
 * read it (case:read) or the packet is refused. A grievance the assembler cannot read answers 404.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '@/lib/api/errors';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { actionForClass, classifyDocument, DEFAULT_DOCUMENT_CLASS_POLICY, type DocumentInfoClass } from '@/lib/authority/document-class';
import { decideCase } from '@/lib/authority/store/route-adapter';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import type { RepresentationActor } from './service';

export const HANDOFF_PACKET_VERSION = 'ue-handoff-packet/1';

export const HandoffPacketInputSchema = z
  .object({ recipientUserId: z.string().trim().min(1).max(200), handoffRecordId: z.string().uuid().nullable().default(null) })
  .strict();

async function queryRows<T>(tx: RLSTx, query: ReturnType<typeof sql>): Promise<T[]> {
  const result = (await tx.execute(query)) as unknown;
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] })?.rows ?? []) as T[];
}

function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

export const sha256Of = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');

interface DocumentRow {
  id: string;
  title: string | null;
  name: string;
  mime_type: string | null;
  sha256: string | null;
  uploaded_by: string | null;
  privacy_label: string | null;
  contains_legal_privilege: boolean;
  third_party_sensitive: boolean;
}

export type WithheldReason = 'recipient_lacks_class_authority' | 'privileged_requires_kernel_authority' | 'class_never_released';

export interface PacketManifest {
  version: string;
  packetId: string;
  grievanceId: string;
  handoffRecordId: string | null;
  recipientUserId: string;
  assembledBy: string;
  documentClassPolicy: { version: string; approvedBy: string | null };
  sections: Array<{ name: string; count: number; sha256: string }>;
  documents: {
    included: Array<{ documentId: string; class: DocumentInfoClass; basis: 'kernel' | 'document_grant'; contentSha256: string | null }>;
    withheld: Array<{ documentId: string; class: DocumentInfoClass; reason: WithheldReason; requiredAuthority: string | null }>;
  };
  packetSha256: string;
}

async function allowed(tx: RLSTx, organizationId: string, userId: string, caseId: string, action: string) {
  const decision = await decideCase(tx, { userId, organizationId, caseId, action } as Parameters<typeof decideCase>[1]);
  return decision.effect === 'allow';
}

export async function assembleHandoffPacket(actor: RepresentationActor, grievanceId: string, input: z.infer<typeof HandoffPacketInputSchema>) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const org = actor.organizationId;
    const [grievance] = await queryRows<Record<string, unknown>>(tx, sql`SELECT id::text, grievance_number, type::text AS type, status::text AS status,
        priority::text AS priority, step::text AS step, title, description, incident_date, filed_date, employer_id::text AS employer_id, cba_id::text AS cba_id
      FROM grievances WHERE id = ${grievanceId}::uuid AND organization_id = ${org}::uuid FOR UPDATE`);
    if (!grievance) throw ApiError.notFound('Grievance');
    if (!(await allowed(tx, org, actor.userId, grievanceId, 'case:read'))) throw ApiError.notFound('Grievance');

    const refuse = async (code: string, message: string) => {
      await persistAtomicAudit(tx, { organizationId: org, userId: actor.userId, action: 'grievance_handoff_packet.assemble', resourceType: 'grievances', resourceId: grievanceId, details: { refused: code, recipientUserId: input.recipientUserId } }, 'failure');
      throw ApiError.forbidden(message);
    };
    if (!(await allowed(tx, org, actor.userId, grievanceId, 'case:export_sealed_evidence'))) await refuse('assembler_lacks_export_authority', 'Assembling a handoff packet needs export authority on this grievance.');
    if (input.recipientUserId === actor.userId) await refuse('recipient_is_assembler', 'The recipient of a handoff packet must be someone other than the assembler.');
    if (!(await allowed(tx, org, input.recipientUserId, grievanceId, 'case:read'))) await refuse('recipient_not_authorized', 'The recipient has no authority to receive this grievance.');

    if (input.handoffRecordId) {
      const [handoff] = await queryRows<{ id: string }>(tx, sql`SELECT id::text FROM grievance_representation_records
        WHERE id = ${input.handoffRecordId}::uuid AND grievance_id = ${grievanceId}::uuid AND organization_id = ${org}::uuid AND record_kind = 'final_level_handoff'`);
      if (!handoff) throw ApiError.notFound('Final-level handoff record');
    }

    const timeline = await queryRows<Record<string, unknown>>(tx, sql`SELECT id::text, event_type::text AS event_type, created_at
      FROM grievance_events WHERE grievance_id = ${grievanceId}::uuid ORDER BY created_at, id`);
    const deadlines = await queryRows<Record<string, unknown>>(tx, sql`SELECT id::text, deadline_type, due_date, status, confirmation_status,
        calculated_due_date, calculation_provenance FROM grievance_deadlines WHERE grievance_id = ${grievanceId}::uuid ORDER BY due_date, id`);
    const records = await queryRows<Record<string, unknown>>(tx, sql`SELECT id::text, record_kind, parent_record_id::text AS parent_record_id, actor_office,
        payload, recorded_by, recorded_at FROM grievance_representation_records
      WHERE grievance_id = ${grievanceId}::uuid AND organization_id = ${org}::uuid ORDER BY recorded_at, id`);
    const documents = await queryRows<DocumentRow>(tx, sql`SELECT DISTINCT d.id::text, d.title, d.name, d.mime_type, d.sha256, d.uploaded_by,
        d.privacy_label::text AS privacy_label, COALESCE(d.contains_legal_privilege, false) AS contains_legal_privilege,
        (COALESCE(d.contains_medical_sensitive, false) OR COALESCE(d.medical_sensitive, false)
         OR COALESCE(d.disciplinary_sensitive, false) OR COALESCE(d.member_pii, false)) AS third_party_sensitive
      FROM documents d JOIN document_links l ON l.document_id = d.id AND l.organization_id = d.organization_id
      WHERE d.organization_id = ${org}::uuid AND d.status = 'active' AND l.linked_entity_type::text = 'grievance' AND l.linked_entity_id = ${grievanceId}::uuid
      ORDER BY 1`);
    const grants = new Set(
      (
        await queryRows<{ document_id: string }>(tx, sql`SELECT document_id::text FROM document_access_grants
          WHERE organization_id = ${org}::uuid AND user_id = ${input.recipientUserId} AND status = 'active' AND can_view = true
            AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`)
      ).map((g) => g.document_id),
    );

    const policy = DEFAULT_DOCUMENT_CLASS_POLICY;
    const decided = new Map<string, boolean>();
    const recipientMay = async (action: string) => {
      if (!decided.has(action)) decided.set(action, await allowed(tx, org, input.recipientUserId, grievanceId, action));
      return decided.get(action)!;
    };
    const included: PacketManifest['documents']['included'] = [];
    const withheld: PacketManifest['documents']['withheld'] = [];
    const includedDocuments: Array<Record<string, unknown>> = [];
    for (const doc of documents) {
      const cls = classifyDocument(
        { uploadedBy: doc.uploaded_by, label: doc.privacy_label, containsLegalPrivilege: doc.contains_legal_privilege, thirdPartySensitive: doc.third_party_sensitive },
        input.recipientUserId,
        policy,
      );
      const action = actionForClass(cls);
      let basis: 'kernel' | 'document_grant' | null = null;
      if (action && (await recipientMay(action))) basis = 'kernel';
      else if (cls === 'third_party_restricted' && grants.has(doc.id)) basis = 'document_grant';
      if (basis) {
        included.push({ documentId: doc.id, class: cls, basis, contentSha256: doc.sha256 });
        includedDocuments.push({ id: doc.id, title: doc.title, name: doc.name, mimeType: doc.mime_type, contentSha256: doc.sha256, class: cls });
      } else {
        withheld.push({
          documentId: doc.id,
          class: cls,
          reason: action === null ? 'class_never_released' : cls === 'privileged' ? 'privileged_requires_kernel_authority' : 'recipient_lacks_class_authority',
          requiredAuthority: action,
        });
      }
    }

    const content = { caseRecord: grievance, timeline, deadlines, representationRecords: records, documents: includedDocuments };
    const sections = Object.entries(content).map(([name, value]) => ({ name, count: Array.isArray(value) ? value.length : 1, sha256: sha256Of(value) }));
    const [{ id: packetId }] = await queryRows<{ id: string }>(tx, sql`SELECT gen_random_uuid()::text AS id`);
    const body: Omit<PacketManifest, 'packetSha256'> = {
      version: HANDOFF_PACKET_VERSION,
      packetId,
      grievanceId,
      handoffRecordId: input.handoffRecordId,
      recipientUserId: input.recipientUserId,
      assembledBy: actor.userId,
      documentClassPolicy: { version: policy.version, approvedBy: policy.approvedBy },
      sections,
      documents: { included, withheld },
    };
    const manifest: PacketManifest = { ...body, packetSha256: sha256Of({ manifest: body, content }) };

    await tx.execute(sql`INSERT INTO grievance_handoff_packets
      (id, organization_id, grievance_id, handoff_record_id, recipient_user_id, assembled_by, manifest, content, packet_sha256, included_documents, withheld_documents)
      VALUES (${packetId}::uuid, ${org}::uuid, ${grievanceId}::uuid, ${input.handoffRecordId}::uuid, ${input.recipientUserId}, ${actor.userId},
        ${JSON.stringify(manifest)}::jsonb, ${JSON.stringify(content)}::jsonb, ${manifest.packetSha256}, ${included.length}, ${withheld.length})`);
    await persistAtomicAudit(tx, {
      organizationId: org,
      userId: actor.userId,
      action: 'grievance_handoff_packet.assemble',
      resourceType: 'grievance_handoff_packets',
      resourceId: packetId,
      details: { grievanceId, recipientUserId: input.recipientUserId, packetSha256: manifest.packetSha256, included: included.length, withheld: withheld.length },
    });
    return { packetId, manifest };
  });
}

/** Packets of a grievance (manifests only). The assembler-side read needs case:read_internal. */
export async function listHandoffPackets(actor: RepresentationActor, grievanceId: string) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const [found] = await queryRows<{ id: string }>(tx, sql`SELECT id::text FROM grievances WHERE id = ${grievanceId}::uuid AND organization_id = ${actor.organizationId}::uuid`);
    if (!found || !(await allowed(tx, actor.organizationId, actor.userId, grievanceId, 'case:read'))) throw ApiError.notFound('Grievance');
    if (!(await allowed(tx, actor.organizationId, actor.userId, grievanceId, 'case:read_internal'))) throw ApiError.forbidden('This action is not permitted for this grievance.');
    return queryRows<Record<string, unknown>>(tx, sql`SELECT id::text, recipient_user_id, assembled_by, assembled_at, packet_sha256, included_documents, withheld_documents, manifest
      FROM grievance_handoff_packets WHERE grievance_id = ${grievanceId}::uuid AND organization_id = ${actor.organizationId}::uuid ORDER BY assembled_at DESC, id`);
  });
}
