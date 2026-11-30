'use client'
/** Actual referral command with independent server readback. Institutional decisions are made in the representation
 * record, and are always rechecked by POST; the browser never grants eligibility from its own cached state. */
import { useState } from 'react'
import { z } from 'zod'
import { procedureRequest, ProcedureRequestError, jsonBody, text } from '@/lib/procedural-rules/client/model'
import { Action, Field, Form, useProcedureOperation, useProcedureWords } from './controls'

const ArbitrationReceipt = z.object({ id: z.string().uuid(), grievanceId: z.string().uuid(),
  arbitrationNumber: z.string().min(1), boardName: z.string().min(1), boardType: z.string().min(1), status: z.string() })
const Input = ArbitrationReceipt.pick({ arbitrationNumber: true, boardName: true, boardType: true })
  .extend({ arbitrationNumber: z.string().trim().min(1).max(50), boardName: z.string().trim().min(1).max(255), boardType: z.string().trim().min(1).max(100) }).strict()

export function AdjudicationReferralConsole({ grievanceId }: { grievanceId: string }) {
  const t = useProcedureWords(), op = useProcedureOperation()
  const [attempt, setAttempt] = useState<z.infer<typeof Input> | null>(null)
  const [receipt, setReceipt] = useState<z.infer<typeof ArbitrationReceipt> | null>(null)
  function check(row: z.infer<typeof ArbitrationReceipt>, input: z.infer<typeof Input>) {
    if (row.grievanceId !== grievanceId || row.arbitrationNumber !== input.arbitrationNumber || row.boardName !== input.boardName || row.boardType !== input.boardType)
      throw new ProcedureRequestError(t('The saved proceeding differs from the requested referral. Review the record before another write.', 'La procédure enregistrée diffère du renvoi demandé. Vérifiez le dossier avant toute autre écriture.'), true)
  }
  function reconcile() {
    if (!attempt) return
    void op.reconcile(async signal => {
      const rows = await procedureRequest(`/api/arbitrations?grievanceId=${encodeURIComponent(grievanceId)}&arbitrationNumber=${encodeURIComponent(attempt.arbitrationNumber)}`, z.array(ArbitrationReceipt), signal)
      if (rows.length !== 1) throw new Error(t('The attempted referral has no unique saved record. Review the proceeding reference before retrying.', 'Le renvoi tenté ne correspond pas à un dossier enregistré unique. Vérifiez la référence avant de réessayer.'))
      check(rows[0], attempt)
      setReceipt(rows[0])
    })
  }
  return <section className="space-y-3 rounded border p-3" aria-label={t('Governed adjudication referral', 'Renvoi à l’arbitrage régi')}>
    <h3 className="font-semibold">{t('Adjudication referral', 'Renvoi à l’arbitrage')}</h3>
    <p>{t('Record an eligible adjudicability finding and every approval and representation the adopted procedure requires first. An internal final decision or handoff packet does not establish eligibility. Creating this record does not submit a filing to an external tribunal.', 'Consignez d’abord une conclusion d’admissibilité et chaque approbation et représentation exigées par la procédure adoptée. Une décision interne finale ou un dossier de transmission n’établit pas l’admissibilité. La création de ce dossier ne dépose pas une demande auprès d’un tribunal externe.')}</p>
    <Form busy={op.busy || op.requiresReload} onSubmit={form => {
      void op.run(async (signal, accepted) => {
        const input = Input.parse({ arbitrationNumber: text(form, 'arbitrationNumber'), boardName: text(form, 'boardName'), boardType: text(form, 'boardType') })
        setAttempt(input); setReceipt(null)
        const answer = await procedureRequest('/api/arbitrations', ArbitrationReceipt, signal, jsonBody('POST', { ...input, grievanceId }))
        accepted()
        check(answer, input)
        const saved = await procedureRequest(`/api/arbitrations/${answer.id}`, ArbitrationReceipt, signal)
        check(saved, input)
        setReceipt(saved)
      })
    }}>
      <Field required name="arbitrationNumber" label={t('Actual proceeding reference', 'Référence réelle de la procédure')} />
      <Field required name="boardName" label={t('Applicable board or tribunal', 'Commission ou tribunal applicable')} />
      <Field required name="boardType" label={t('Source-defined proceeding type', 'Type de procédure défini par la source')} />
      <Action type="submit" disabled={op.busy || op.requiresReload}>{t('Record governed referral', 'Consigner le renvoi régi')}</Action>
    </Form>
    {attempt && <Action onClick={reconcile} disabled={op.busy}>{t('Reconcile the attempted referral', 'Vérifier le renvoi tenté')}</Action>}
    {op.feedback}
    {receipt && <p role="status">{t('Saved proceeding independently read back', 'Procédure enregistrée relue indépendamment')}: {receipt.arbitrationNumber} · {receipt.status}</p>}
  </section>
}
