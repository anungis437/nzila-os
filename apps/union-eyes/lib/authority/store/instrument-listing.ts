/**
 * Authority store — the caller's own instruments.
 *
 * A principal may always see the mandates and delegations they hold, and those they issued, with the state the kernel
 * would judge them in right now (live, not yet effective, expired, revoked, suspended or awaiting acceptance). It is
 * never a directory of everyone's authority: rows that neither name the caller as holder nor as issuer are not read.
 */
import { assessDelegation, assessMandate } from '../common'
import type { EnforcementDeps } from './enforce'
import { bindSessionActor, type SqlExecutor } from './executor'
import { mapDelegation, mapMandate } from './facts'
import { requirePrincipals, requireUuids } from './mutations'

type Row = Record<string, unknown>

export interface InstrumentView {
  id: string
  instrumentType: 'mandate' | 'delegation'
  role: 'holder' | 'issuer'
  kind: string
  powers: readonly string[]
  holderUserId: string
  issuerUserId: string
  status: string
  effectiveAt: string
  expiresAt: string | null
  revokedAt: string | null
  /** The kernel's own verdict at the time of reading. */
  effective: boolean
  reasons: readonly string[]
}

export async function listOwnInstruments(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: { organizationId: string; userId: string },
): Promise<InstrumentView[]> {
  requireUuids(i.organizationId)
  requirePrincipals(i.userId)
  await bindSessionActor(exec, i.userId, 'reader')
  const now = (deps.now ?? (() => new Date()))()
  const mandates = (
    await exec.query<Row>(
      `SELECT m.*, (SELECT a.accepted_at FROM public.ue_authority_acceptances a
                     WHERE a.organization_id = m.organization_id AND a.instrument_type = 'mandate' AND a.instrument_id = m.id) AS accepted_at
         FROM public.ue_authority_mandates m
        WHERE m.organization_id = $1 AND (m.principal_user_id = $2 OR m.granted_by = $2)
        ORDER BY m.effective_at DESC, m.id LIMIT 200`,
      [i.organizationId, i.userId],
    )
  ).rows
  const delegations = (
    await exec.query<Row>(
      `SELECT d.*, (SELECT a.accepted_at FROM public.ue_authority_acceptances a
                     WHERE a.organization_id = d.organization_id AND a.instrument_type = 'delegation' AND a.instrument_id = d.id) AS accepted_at
         FROM public.ue_authority_delegations d
        WHERE d.organization_id = $1 AND (d.delegate_user_id = $2 OR d.delegator_user_id = $2)
        ORDER BY d.effective_at DESC, d.id LIMIT 200`,
      [i.organizationId, i.userId],
    )
  ).rows
  const out: InstrumentView[] = []
  for (const r of mandates) {
    const m = mapMandate(r)
    const verdict = assessMandate(m, i.organizationId, now)
    out.push({
      id: m.id, instrumentType: 'mandate', role: m.principalUserId === i.userId ? 'holder' : 'issuer', kind: m.kind, powers: m.powers,
      holderUserId: m.principalUserId, issuerUserId: m.grantedBy, status: m.status, effectiveAt: m.effectiveAt.toISOString(),
      expiresAt: m.expiresAt?.toISOString() ?? null, revokedAt: m.revokedAt?.toISOString() ?? null,
      effective: verdict.effective, reasons: verdict.reasons.map((x) => x.code),
    })
  }
  for (const r of delegations) {
    const d = mapDelegation(r)
    const verdict = assessDelegation(d, i.organizationId, now)
    out.push({
      id: d.id, instrumentType: 'delegation', role: d.delegateUserId === i.userId ? 'holder' : 'issuer', kind: `delegation:${d.office}`, powers: d.actions,
      holderUserId: d.delegateUserId, issuerUserId: d.delegatorUserId, status: d.status, effectiveAt: d.effectiveAt.toISOString(),
      expiresAt: d.expiresAt?.toISOString() ?? null, revokedAt: d.revokedAt?.toISOString() ?? null,
      effective: verdict.effective, reasons: verdict.reasons.map((x) => x.code),
    })
  }
  return out
}
