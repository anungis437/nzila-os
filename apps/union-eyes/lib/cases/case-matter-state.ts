/** Read projection only: continuation fields must come from an already-authorized, governed source query. */
export interface CaseMatterState {
  status: string
  caseKind?: 'claim' | 'grievance'
  resolutionOutcome?: string | null
  formalGrievanceId?: string | null
  formalGrievanceStatus?: string | null
  resolvedAt?: Date | null
  formalResolvedAt?: Date | null
}
const PRIMARY_ACTIVE = new Set(['submitted','under_review','assigned','investigation','pending_documentation'])
const PRIMARY_TERMINAL = new Set(['resolved','closed','rejected','denied'])
const FORMAL_ACTIVE = new Set(['draft','new','filed','acknowledged','investigating','response_due','response_received','escalated','mediation','arbitration'])
const FORMAL_TERMINAL = new Set(['settled','withdrawn','denied','closed','converted','closed_no_case'])
export const isFormalReferral = (row: CaseMatterState) => row.caseKind !== 'grievance' && row.resolutionOutcome === 'escalated_to_grievance'
export const verifiedContinuationId = (row: CaseMatterState) => isFormalReferral(row) && typeof row.formalGrievanceId === 'string' && row.formalGrievanceId.trim() ? row.formalGrievanceId : null
export function caseMatterPhase(row: CaseMatterState): 'active' | 'resolved' | 'unknown' {
  if (row.caseKind === 'grievance') return FORMAL_ACTIVE.has(row.status) ? 'active' : FORMAL_TERMINAL.has(row.status) ? 'resolved' : 'unknown'
  if (isFormalReferral(row)) {
    if (!verifiedContinuationId(row) || !row.formalGrievanceStatus) return 'unknown'
    return FORMAL_ACTIVE.has(row.formalGrievanceStatus) ? 'active' : FORMAL_TERMINAL.has(row.formalGrievanceStatus) ? 'resolved' : 'unknown'
  }
  return PRIMARY_ACTIVE.has(row.status) ? 'active' : PRIMARY_TERMINAL.has(row.status) ? 'resolved' : 'unknown'
}
export const isCaseMatterActive = (row: CaseMatterState) => caseMatterPhase(row) === 'active'
export const isCaseMatterResolved = (row: CaseMatterState) => caseMatterPhase(row) === 'resolved'
/** A referral timestamp is never a formal closure timestamp. */
export function caseMatterResolvedAt(row: CaseMatterState): Date | null {
  if (!isCaseMatterResolved(row)) return null
  return isFormalReferral(row) ? row.formalResolvedAt ?? null : row.resolvedAt ?? null
}
/** One coherent primary/formal identity is counted once. Unrelated same-UUID parents stay distinct. */
export function uniqueCaseMatters<T extends CaseMatterState & { id: string }>(rows: T[]): T[] {
  const selected = new Map<string,T>()
  for (const row of rows) {
    const formal = verifiedContinuationId(row)
    const key = formal ? `formal:${formal}` : `${row.caseKind === 'grievance' ? 'formal' : 'claim'}:${row.id}`
    const previous = selected.get(key)
    if (!previous) { selected.set(key,row); continue }
    if (verifiedContinuationId(previous)) {
      if (!previous.formalResolvedAt && row.caseKind === 'grievance') selected.set(key,{...previous,formalResolvedAt:row.resolvedAt ?? null})
    } else if (formal) selected.set(key,{...row,formalResolvedAt:row.formalResolvedAt ?? (previous.caseKind === 'grievance' ? previous.resolvedAt : null) ?? null})
  }
  return [...selected.values()]
}
const FORMAL_LABELS: Record<string,[string,string]> = {
  draft:['Draft','Brouillon'],new:['New','Nouveau'],filed:['Filed','Déposé'],acknowledged:['Acknowledged','Accusé de réception'],
  investigating:['Investigation','Enquête'],response_due:['Response due','Réponse attendue'],response_received:['Response received','Réponse reçue'],
  escalated:['Escalated','À un niveau supérieur'],mediation:['Mediation','Médiation'],arbitration:['Arbitration','Arbitrage'],
  settled:['Settled','Réglé'],withdrawn:['Withdrawn','Retiré'],denied:['Denied','Refusé'],closed:['Closed','Fermé'],converted:['Converted','Converti'],closed_no_case:['Closed without case','Fermé sans dossier'],
}
export function caseContinuationLabel(row: CaseMatterState, locale: string): string | null {
  if (!isFormalReferral(row)) return null
  const fr = locale.startsWith('fr')
  if (!verifiedContinuationId(row)) return fr ? 'Renvoi consigné · suivi non disponible' : 'Referral recorded · continuation unavailable'
  const label = row.formalGrievanceStatus ? FORMAL_LABELS[row.formalGrievanceStatus]?.[fr ? 1 : 0] : null
  return `${fr ? 'Grief formel' : 'Formal grievance'} · ${label ?? (fr ? 'état non disponible' : 'status unavailable')}`
}
