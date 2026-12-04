/** Browser-only receipt verification. Request/account/tenant identity comes from the server page, never Entra subject text. */
import { z } from 'zod'
import { TENANT_EXIT_MAX_BYTES, TENANT_EXIT_PURPOSE, TENANT_EXIT_BOUNDARIES } from './contract'
import { readBoundedCaseExport } from '@/lib/cases/case-evidence-export-client'
const artifactSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unavailable') }).strict(),
  z
    .object({
      state: z.literal('stored_verified'),
      id: z.string().uuid(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      bytes: z.number().int().positive().max(TENANT_EXIT_MAX_BYTES),
      inventory: z.array(
        z.object({
          kind: z.literal('claim'),
          id: z.string().uuid(),
          disposition: z.enum(['included', 'not_available_for_export']),
        }),
      ),
      downloadRequiresCurrentCaseAuthority: z.literal(true),
    })
    .strict(),
])
export const exitRequestViewSchema = z
  .object({
    id: z.string().uuid(),
    organizationId: z.string().uuid(),
    userId: z.string().min(1),
    operationId: z.string().uuid(),
    reason: z.string(),
    cases: z.array(z.object({ kind: z.literal('claim'), id: z.string().uuid() })),
    status: z.enum(['requested', 'partial_ready', 'blocked', 'transfer_recorded', 'cancelled']),
    revision: z.number().int().nonnegative(),
    institutionDisposition: z.literal('blocked_missing_adopted_controller_retention_holds'),
    blockReason: z.string().nullable(),
    artifactId: z.string().uuid().nullable(),
    transfer: z
      .object({ sha256: z.string(), bytes: z.number(), acknowledgedAt: z.string() })
      .nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    boundaries: z.unknown(),
    artifact: artifactSchema.nullable().optional(),
  })
  .strict()
export type ExitRequestView = z.infer<typeof exitRequestViewSchema>
const exitCursorSchema=z.object({createdAt:z.string().nullable(),id:z.uuid()}).nullable()
const candidatePageSchema=z.object({items:z.array(z.object({id:z.uuid(),claimNumber:z.string().nullable(),claimType:z.string().nullable()})),nextCursor:exitCursorSchema})
const requestPageSchema=z.object({items:z.array(z.unknown()),nextCursor:exitCursorSchema})
export function readExitCandidatePage(value:unknown){return candidatePageSchema.parse(value)}
export function readExitRequestPage(value:unknown,identity:{organizationId:string;userId:string}){
  const page=requestPageSchema.parse(value)
  return {items:page.items.map(row=>readExitRequestView(row,identity)),nextCursor:page.nextCursor}
}
export function readExitRequestView(
  value: unknown,
  identity: { organizationId: string; userId: string },
  expected?: { id?: string; operationId?: string },
) {
  const row = exitRequestViewSchema.parse(value)
  if (
    row.organizationId !== identity.organizationId ||
    row.userId !== identity.userId ||
    (expected?.id && row.id !== expected.id) ||
    (expected?.operationId && row.operationId !== expected.operationId) ||
    JSON.stringify(row.boundaries) !== JSON.stringify(TENANT_EXIT_BOUNDARIES)
  )
    throw Error('EXIT_RESPONSE_BINDING_REFUSED')
  return row
}
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('')
export async function verifyExitDownload(
  response: Response,
  signal: AbortSignal,
  request: ExitRequestView,
) {
  const artifact = request.artifact
  if (
    !artifact ||
    artifact.state !== 'stored_verified' ||
    !response.ok ||
    response.headers.get('X-Exit-Request-Id') !== request.id ||
    response.headers.get('X-Exit-Artifact-Id') !== artifact.id ||
    response.headers.get('X-Artifact-Sha256') !== artifact.sha256
  )
    throw Error('EXIT_DOWNLOAD_BINDING_REFUSED')
  const downloadToken = response.headers.get('X-Exit-Download-Receipt')
  if (!downloadToken || !/^[a-f0-9]{64}$/.test(downloadToken))
    throw Error('EXIT_DOWNLOAD_RECEIPT_REQUIRED')
  const bytes = await readBoundedCaseExport(
    response,
    signal,
    'application/json',
    TENANT_EXIT_MAX_BYTES,
  )
  if (
    bytes.length !== artifact.bytes ||
    bytes.length > TENANT_EXIT_MAX_BYTES ||
    hex(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))) !== artifact.sha256
  )
    throw Error('EXIT_DOWNLOAD_DIGEST_REFUSED')
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (
    value?.purpose !== TENANT_EXIT_PURPOSE ||
    value.version !== 1 ||
    value.requestId !== request.id ||
    value.artifactId !== artifact.id ||
    value.organizationId !== request.organizationId ||
    value.exportedBy !== request.userId ||
    JSON.stringify(value.boundaries) !== JSON.stringify(TENANT_EXIT_BOUNDARIES) ||
    !Array.isArray(value.caseEvidence) ||
    !Array.isArray(value.inventory)
  )
    throw Error('EXIT_DOWNLOAD_MANIFEST_REFUSED')
  if (
    value.sourceCapture?.contract !== 'single_read_committed_statement' ||
    typeof value.sourceCapture.snapshot !== 'string' ||
    typeof value.sourceCapture.capturedAt !== 'string'
  )
    throw Error('EXIT_DOWNLOAD_SOURCE_CAPTURE_REFUSED')
  const selected = new Set(request.cases.map((x) => x.id)),
    included = artifact.inventory
      .filter((x) => x.disposition === 'included')
      .map((x) => x.id)
      .sort(),
    seen: string[] = []
  for (const envelope of value.caseEvidence) {
    const p = envelope?.pack,
      m = envelope?.manifest
    if (
      !p ||
      !m ||
      p.organizationId !== request.organizationId ||
      p.exportedBy !== request.userId ||
      !selected.has(p.caseId) ||
      m.caseId !== p.caseId ||
      m.organizationId !== request.organizationId ||
      m.exportedBy !== request.userId ||
      p.caseRecord?.claimId !== p.caseId ||
      p.caseRecord?.organizationId !== request.organizationId ||
      !Array.isArray(p.notes) ||
      !Array.isArray(p.auditTrail) ||
      !Array.isArray(m.artifacts) ||
      m.artifacts.length !== 4
    )
      throw Error('EXIT_DOWNLOAD_CASE_BINDING_REFUSED')
    const components: Record<string, unknown> = {
        caseRecord: p.caseRecord,
        notes: p.notes,
        auditTrail: p.auditTrail,
        evidencePack: p,
      },
      names = new Set<string>()
    for (const item of m.artifacts) {
      if (
        typeof item?.name !== 'string' ||
        !Object.hasOwn(components, item.name) ||
        names.has(item.name)
      )
        throw Error('EXIT_DOWNLOAD_COMPONENT_REFUSED')
      const data = new TextEncoder().encode(JSON.stringify(components[item.name]))
      if (
        item.bytes !== data.byteLength ||
        item.sha256 !== hex(await crypto.subtle.digest('SHA-256', data))
      )
        throw Error('EXIT_DOWNLOAD_COMPONENT_REFUSED')
      names.add(item.name)
    }
    seen.push(p.caseId)
  }
  if (
    JSON.stringify(seen.sort()) !== JSON.stringify(included) ||
    new Set(seen).size !== seen.length
  )
    throw Error('EXIT_DOWNLOAD_COVERAGE_REFUSED')
  return {
    bytes: new Uint8Array(bytes),
    receipt: {
      artifactId: artifact.id,
      sha256: artifact.sha256,
      bytes: artifact.bytes,
      confirmation: 'downloaded_and_digest_verified' as const,
      downloadToken,
    },
  }
}
