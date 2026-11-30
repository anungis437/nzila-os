import {externalPacketRequests,externalPacketEvents} from '../../db/schema/external-packet-schema'
/** New stores must reach the actual application export before direct-import fallbacks. */
import { ueOperationalIncidents } from '../../db/schema/domains/infrastructure/operational-controls'
import { healthSafetyIncidentBindings } from '../../db/schema/domains/health-safety'
import { healthSafetyCommitteeCaseContexts, healthSafetyIntakeFollowups } from '../../db/schema/health-safety-workflows'
import { institutionExitRequests, institutionExitReceipts } from '../../db/schema/institution-exit-schema'
import { assertDrizzleFamilyReachability, assertDrizzleFamilyForeignKeys } from './declared-family-projection'
import type { SourceTable } from './source'

export const CURRENT_WORKFLOW_STORE_FAMILIES = [
  { family: 'operational-incidents', declarations: [ueOperationalIncidents], sourceDeclarations:['0109_operational_controls'] },
  { family: 'health-safety-workflows', declarations: [healthSafetyIncidentBindings, healthSafetyCommitteeCaseContexts, healthSafetyIntakeFollowups], sourceDeclarations:['0111_health_safety_case_boundary','0118_health_safety_source_context_and_followthrough'] },
  { family: 'institution-exit-metadata', declarations: [institutionExitRequests, institutionExitReceipts], sourceDeclarations:['0119_institution_exit_metadata_protocol'] },
  { family: 'external-packet-declarations', declarations:[externalPacketRequests,externalPacketEvents], sourceDeclarations:['0114_external_packet_purpose'] },
] as const

export function assertWorkflowFamilyExports(schema: Record<string, unknown>) {
  for (const { family, declarations } of CURRENT_WORKFLOW_STORE_FAMILIES)
    assertDrizzleFamilyReachability(family, declarations, schema)
}
export function assertWorkflowFamilyForeignKeys(tables: readonly SourceTable[]) {
  for (const { family, declarations } of CURRENT_WORKFLOW_STORE_FAMILIES)
    assertDrizzleFamilyForeignKeys(family, declarations, tables)
}
