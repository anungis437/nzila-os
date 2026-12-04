'use client'
/**
 * The member's rights determination under the organization's adopted rights policy. Read-only: it shows what the policy
 * derives from the documentary facts, including what must be reviewed by a person; it grants and changes nothing.
 */
import { useCallback, useEffect, useState } from 'react'
import { useLocale } from 'next-intl'
import { z } from 'zod'
import { failureText } from '@/lib/client/api-envelope'
import { membershipRead } from '@/lib/membership/lifecycle/client'
import { MEMBER_RIGHTS } from '@/lib/membership/lifecycle/rights-policy'

const view = z.object({
  memberId: z.string().uuid(),
  policy: z.object({ version: z.number().int(), sourceInstrument: z.string().nullable(), approvedAt: z.string().nullable() }).passthrough().nullable(),
  determinations: z.array(z.object({
    right: z.enum(MEMBER_RIGHTS),
    outcome: z.enum(['eligible', 'not_eligible', 'requires_review', 'no_adopted_policy', 'policy_invalid']),
    reasons: z.array(z.string()),
    policyVersion: z.number().int().nullable(),
  })),
})
type View = z.infer<typeof view>

const RIGHT_LABEL: Record<(typeof MEMBER_RIGHTS)[number], [string, string]> = {
  representation: ['Representation', 'Représentation'],
  democratic_vote: ['Vote in union decisions', 'Vote aux décisions syndicales'],
  office_candidacy: ['Candidacy for office', 'Candidature à une fonction'],
  strike_ratification_vote: ['Strike and ratification vote', 'Vote de grève et de ratification'],
}
const OUTCOME_LABEL: Record<View['determinations'][number]['outcome'], [string, string]> = {
  eligible: ['Eligible under the adopted policy', 'Admissible selon la politique adoptée'],
  not_eligible: ['Not eligible under the adopted policy', 'Non admissible selon la politique adoptée'],
  requires_review: ['Requires review by a person', 'Exige l’examen d’une personne'],
  no_adopted_policy: ['No adopted rights policy', 'Aucune politique de droits adoptée'],
  policy_invalid: ['The adopted policy cannot be applied', 'La politique adoptée ne peut pas être appliquée'],
}

export function MemberRightsPanel({ memberId }: { memberId: string }) {
  const fr = useLocale().startsWith('fr')
  const t = useCallback((en: string, frText: string) => (fr ? frText : en), [fr])
  const [data, setData] = useState<View | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    membershipRead(`/api/members/${memberId}/rights`, controller.signal)
      .then((body) => {
        const parsed = view.parse(body)
        if (parsed.memberId !== memberId) throw new Error('member changed')
        if (!controller.signal.aborted) setData(parsed)
      })
      .catch((problem) => {
        if (!controller.signal.aborted) setError(failureText(problem, t('The rights determination could not be read.', 'La détermination des droits n’a pas pu être lue.')))
      })
    return () => controller.abort()
  }, [memberId, t])
  return (
    <section aria-labelledby="member-rights-heading" className="space-y-2 rounded border p-4">
      <h2 id="member-rights-heading" className="text-lg font-semibold">{t('Rights determination', 'Détermination des droits')}</h2>
      <p className="text-sm">{t('Derived from the recorded facts under the organization’s adopted rights policy. It changes no access or office; a missing payroll deduction never removes representation.', 'Découle des faits consignés selon la politique de droits adoptée par l’organisation. Elle ne modifie aucun accès ni aucune fonction; une retenue salariale manquante ne retire jamais la représentation.')}</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!error && !data && <p role="status" className="text-sm">{t('Loading…', 'Chargement…')}</p>}
      {data && (
        <>
          <p className="text-sm">{data.policy ? `${t('Policy version', 'Version de la politique')} ${data.policy.version}${data.policy.sourceInstrument ? ` · ${data.policy.sourceInstrument}` : ''}` : t('No rights policy has been adopted; nothing is presumed.', 'Aucune politique de droits n’a été adoptée; rien n’est présumé.')}</p>
          <dl className="grid gap-2 text-sm md:grid-cols-2">
            {data.determinations.map((d) => (
              <div key={d.right}>
                <dt className="font-medium">{t(...RIGHT_LABEL[d.right])}</dt>
                <dd>{t(...OUTCOME_LABEL[d.outcome])}{d.reasons.length > 0 && <span className="block text-xs text-muted-foreground">{d.reasons.join(', ')}</span>}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  )
}
