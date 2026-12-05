'use client'
/**
 * Structured editor for the organization's member-rights policy (`policy` / `member-rights`). It composes exactly the
 * content the rights evaluator accepts (lib/membership/lifecycle/rights-policy.ts) and validates it with the same schema
 * before anything is submitted; the composed content travels in the form's `content` field, so the version route and
 * its approval are unchanged. A right left without conditions is not governed by the policy (its determination stays
 * `no_adopted_policy`, never eligible by default).
 */
import { useState } from 'react'
import { factKinds, factValues, type FactKind } from '@/lib/membership/lifecycle/contract'
import {
  ADMISSIBLE_EMPLOYMENT_STATUSES,
  EMPLOYMENT_TYPES,
  MEMBER_RIGHTS,
  RIGHTS_POLICY_SCHEMA,
  rightsPolicySchema,
  type MemberRight,
  type RightsCondition,
} from '@/lib/membership/lifecycle/rights-policy'
import { Action, control, useProcedureWords } from '@/components/procedure/controls'

type Draft = Partial<Record<MemberRight, RightsCondition[]>>
type ConditionKind = RightsCondition['kind']

const human = (value: string) => value.replaceAll('_', ' ')

export function draftFromContent(content: unknown): Draft {
  const parsed = rightsPolicySchema.safeParse(content)
  if (!parsed.success) return {}
  return Object.fromEntries(Object.entries(parsed.data.rights).map(([right, rule]) => [right, [...(rule?.allOf ?? [])]])) as Draft
}

export function contentFromDraft(draft: Draft) {
  const rights = Object.fromEntries(
    Object.entries(draft).filter(([, list]) => (list?.length ?? 0) > 0).map(([right, list]) => [right, { allOf: list }]),
  )
  return { schema: RIGHTS_POLICY_SCHEMA, rights }
}

export function RightsPolicyEditor({ initial, name = 'content' }: { initial: unknown; name?: string }) {
  const t = useProcedureWords()
  const [draft, setDraft] = useState<Draft>(() => draftFromContent(initial))
  const content = contentFromDraft(draft)
  const check = rightsPolicySchema.safeParse(content)

  const describe = (c: RightsCondition) =>
    c.kind === 'fact'
      ? `${human(c.facet)} ∈ {${c.anyOf.map(human).join(', ')}}`
      : c.kind === 'employment_type'
        ? `${t('Employment type', 'Type d’emploi')} ∈ {${c.anyOf.map(human).join(', ')}}`
        : c.kind === 'attestation'
          ? `${t('Attestation held', 'Attestation détenue')}: ${human(c.name)}`
          : c.admitStatuses
            ? `${t('Employed in a bargaining unit in scope, status', 'Employé dans une unité de négociation visée, statut')} ∈ {${c.admitStatuses.map(human).join(', ')}}`
            : t('Employed in a bargaining unit in scope', 'Employé dans une unité de négociation visée')

  return (
    <div className="space-y-3">
      <input type="hidden" name={name} value={JSON.stringify(content)} />
      {MEMBER_RIGHTS.map((right) => (
        <fieldset key={right} className="space-y-2 rounded border p-3">
          <legend className="text-sm font-medium">{human(right)}</legend>
          {(draft[right] ?? []).length === 0 ? (
            <p className="text-sm">{t('Not governed by this policy: nobody is presumed eligible.', 'Non régi par cette politique : personne n’est présumé admissible.')}</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {(draft[right] ?? []).map((c, index) => (
                <li key={`${right}:${index}`} className="flex flex-wrap items-center gap-2">
                  <span>{describe(c)}</span>
                  <Action onClick={() => setDraft((d) => ({ ...d, [right]: (d[right] ?? []).filter((_, i) => i !== index) }))}>
                    {t('Remove', 'Retirer')}
                  </Action>
                </li>
              ))}
            </ul>
          )}
          <ConditionBuilder right={right} onAdd={(c) => setDraft((d) => ({ ...d, [right]: [...(d[right] ?? []), c] }))} />
        </fieldset>
      ))}
      {!check.success && (
        <p role="alert" className="text-sm text-destructive">
          {check.error.issues.map((issue) => issue.message).join('; ')}
        </p>
      )}
    </div>
  )
}

function ConditionBuilder({ right, onAdd }: { right: MemberRight; onAdd: (c: RightsCondition) => void }) {
  const t = useProcedureWords()
  const [kind, setKind] = useState<ConditionKind>('fact')
  const [facet, setFacet] = useState<FactKind>(factKinds[0])
  const [values, setValues] = useState<string[]>([])
  const [attestation, setAttestation] = useState('')
  const toggle = (value: string) => setValues((v) => (v.includes(value) ? v.filter((x) => x !== value) : [...v, value]))
  const choices: readonly string[] = kind === 'fact' ? factValues[facet].filter((v) => v !== 'unknown')
    : kind === 'employment_type' ? EMPLOYMENT_TYPES
    : kind === 'bargaining_unit_employment' ? ADMISSIBLE_EMPLOYMENT_STATUSES
    : []
  const id = `rights-${right}`

  function add() {
    if (kind === 'fact' && values.length > 0) onAdd({ kind, facet, anyOf: values })
    else if (kind === 'employment_type' && values.length > 0) onAdd({ kind, anyOf: values as (typeof EMPLOYMENT_TYPES)[number][] })
    else if (kind === 'attestation' && /^[a-z][a-z0-9_]{1,63}$/.test(attestation)) onAdd({ kind, name: attestation })
    // No status ticked admits active employment only, as the policy reads with no statuses named.
    else if (kind === 'bargaining_unit_employment')
      onAdd(values.length ? { kind, admitStatuses: values as (typeof ADMISSIBLE_EMPLOYMENT_STATUSES)[number][] } : { kind })
    else return
    setValues([])
    setAttestation('')
  }

  return (
    <div className="space-y-2 text-sm">
      <label className="block space-y-1">
        <span>{t('Add a condition', 'Ajouter une condition')}</span>
        <select className={control} id={`${id}-kind`} value={kind} onChange={(e) => { setKind(e.target.value as ConditionKind); setValues([]) }}>
          <option value="fact">{t('A recorded membership fact', 'Un fait d’adhésion consigné')}</option>
          <option value="bargaining_unit_employment">{t('Employment in a bargaining unit in scope', 'Emploi dans une unité de négociation visée')}</option>
          <option value="employment_type">{t('Employment type', 'Type d’emploi')}</option>
          <option value="attestation">{t('An attestation held', 'Une attestation détenue')}</option>
        </select>
      </label>
      {kind === 'fact' && (
        <label className="block space-y-1">
          <span>{t('Fact', 'Fait')}</span>
          <select className={control} value={facet} onChange={(e) => { setFacet(e.target.value as FactKind); setValues([]) }}>
            {factKinds.map((f) => <option key={f} value={f}>{human(f)}</option>)}
          </select>
        </label>
      )}
      {choices.length > 0 && (
        <fieldset className="flex flex-wrap gap-3">
          <legend className="sr-only">{t('Accepted values', 'Valeurs acceptées')}</legend>
          {choices.map((value) => (
            <label key={value} className="flex items-center gap-1">
              <input type="checkbox" checked={values.includes(value)} onChange={() => toggle(value)} />
              {human(value)}
            </label>
          ))}
        </fieldset>
      )}
      {kind === 'attestation' && (
        <label className="block space-y-1">
          <span>{t('Attestation name (lowercase, e.g. orientation_completed)', 'Nom de l’attestation (minuscules, p. ex. orientation_completed)')}</span>
          <input className={control} value={attestation} onChange={(e) => setAttestation(e.target.value)} />
        </label>
      )}
      <Action onClick={add}>{t('Add condition', 'Ajouter la condition')}</Action>
    </div>
  )
}
