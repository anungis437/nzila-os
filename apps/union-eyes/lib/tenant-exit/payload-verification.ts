import { createHash } from 'node:crypto'
import { verifySeal, type EvidencePackage } from '@/lib/evidence-export'
import { TENANT_EXIT_BOUNDARIES, TENANT_EXIT_PURPOSE } from './contract'
import type { ExitArtifactBinding } from './artifact-envelope'
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function verifyExitPayload(
  bytes: Buffer,
  binding: ExitArtifactBinding,
  includedCaseIds: readonly string[],
) {
  const value = JSON.parse(bytes.toString('utf8'))
  if (
    value?.purpose !== TENANT_EXIT_PURPOSE ||
    value.version !== 1 ||
    value.requestId !== binding.requestId ||
    value.artifactId !== binding.artifactId ||
    value.organizationId !== binding.organizationId ||
    value.exportedBy !== binding.userId ||
    JSON.stringify(value.boundaries) !== JSON.stringify(TENANT_EXIT_BOUNDARIES) ||
    !Array.isArray(value.caseEvidence) ||
    value.caseEvidence.length !== includedCaseIds.length ||
    !Array.isArray(value.inventory)
  )
    throw Error('TENANT_EXIT_PAYLOAD_BINDING_REFUSED')
  if (
    value.sourceCapture?.contract !== 'single_read_committed_statement' ||
    !/^\d+:\d+:(?:\d+(?:,\d+)*)?$/.test(value.sourceCapture.snapshot) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.sourceCapture.capturedAt)
  )
    throw Error('TENANT_EXIT_SOURCE_CAPTURE_REQUIRED')
  const expected = [...includedCaseIds].sort(),
    seen: string[] = []
  for (const envelope of value.caseEvidence as EvidencePackage[]) {
    const { pack, manifest } = envelope
    if (
      !pack ||
      !manifest ||
      pack.version !== '1.0' ||
      pack.organizationId !== binding.organizationId ||
      pack.exportedBy !== binding.userId ||
      manifest.caseId !== pack.caseId ||
      manifest.organizationId !== binding.organizationId ||
      manifest.exportedBy !== binding.userId ||
      manifest.schemaVersion !== '1.0' ||
      manifest.algorithm !== 'hmac-sha256' ||
      manifest.generatedAt !== pack.exportedAt ||
      pack.caseRecord?.claimId !== pack.caseId ||
      pack.caseRecord?.organizationId !== binding.organizationId ||
      !verifySeal(pack) ||
      !Array.isArray(pack.notes) ||
      !Array.isArray(pack.auditTrail) ||
      !Array.isArray(manifest.artifacts) ||
      manifest.artifacts.length !== 4
    )
      throw Error('TENANT_EXIT_EVIDENCE_PACK_REFUSED')
    const data = {
        caseRecord: pack.caseRecord,
        notes: pack.notes,
        auditTrail: pack.auditTrail,
        evidencePack: pack,
      },
      counts = {
        caseRecord: 1,
        notes: pack.notes.length,
        auditTrail: pack.auditTrail.length,
        evidencePack: 1,
      },
      names = new Set<string>()
    for (const item of manifest.artifacts) {
      if (
        !Object.hasOwn(data, item.name) ||
        names.has(item.name) ||
        item.sha256 !== digest(data[item.name]) ||
        item.bytes !== Buffer.byteLength(JSON.stringify(data[item.name])) ||
        item.count !== counts[item.name]
      )
        throw Error('TENANT_EXIT_MANIFEST_DIGEST_REFUSED')
      names.add(item.name)
    }
    seen.push(pack.caseId)
  }
  if (
    JSON.stringify(seen.sort()) !== JSON.stringify(expected) ||
    new Set(seen).size !== seen.length
  )
    throw Error('TENANT_EXIT_INCLUDED_SCOPE_REFUSED')
  const inventoryIncluded = value.inventory
    .filter((x: { disposition: string }) => x.disposition === 'included')
    .map((x: { id: string }) => x.id)
    .sort()
  if (JSON.stringify(inventoryIncluded) !== JSON.stringify(expected))
    throw Error('TENANT_EXIT_INVENTORY_REFUSED')
  return true
}
