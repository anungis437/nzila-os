'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgreementEditionPointer } from '@/lib/procedural-rules/types'
import { agreementChoices } from '@/lib/procedural-rules/client/model'
import { readAgreementSourceClient } from '@/lib/cba/source-client'
import { failureText } from '@/lib/client/api-envelope'
import { Action, Select, useProcedureWords } from './controls'

/** An old rule pointer is not an attestation that the agreement's current source is unchanged. */
export function AgreementPicker({
  organizationId,
  initial,
  onSelect,
}: {
  organizationId: string
  initial?: AgreementEditionPointer
  onSelect?: (pointer: AgreementEditionPointer | null) => void
}) {
  const t = useProcedureWords()
  const [page, setPage] = useState(1)
  const [list, setList] = useState<Awaited<ReturnType<typeof agreementChoices>> | null>(null)
  const [selected, setSelected] = useState(initial?.agreementId ?? '')
  const [pointer, setPointer] = useState<AgreementEditionPointer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const read = useRef<AbortController | null>(null)
  const notify = useRef(onSelect)
  useEffect(() => {
    notify.current = onSelect
  }, [onSelect])
  useEffect(() => {
    const controller = new AbortController()
    void agreementChoices(organizationId, page, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setList(value)
      })
      .catch((problem) => {
        if (!controller.signal.aborted)
          setError(
            failureText(
              problem,
              t('Could not read agreements.', 'Impossible de lire les conventions.'),
            ),
          )
      })
    return () => controller.abort()
  }, [organizationId, page, t])
  const choose = useCallback(
    async (id: string, expected?: AgreementEditionPointer) => {
      read.current?.abort()
      const controller = new AbortController()
      read.current = controller
      setSelected(id)
      setPointer(null)
      notify.current?.(null)
      setError(null)
      setReading(!!id)
      if (!id) return
      try {
        const result = await readAgreementSourceClient(
          id,
          controller.signal,
          t('Could not read the source.', 'Impossible de lire la source.'),
        )
        if (controller.signal.aborted) return
        if (!result.source)
          throw new Error(
            t(
              'Record and verify this agreement’s source document in the agreement source panel first.',
              'Enregistrez et vérifiez d’abord le document source dans le panneau des conventions.',
            ),
          )
        const next = {
          agreementId: id,
          version: result.agreementVersion,
          documentHash: result.source.contentHash,
        }
        if (
          expected &&
          (expected.version !== next.version || expected.documentHash !== next.documentHash)
        )
          throw new Error(
            t(
              'The agreement edition changed. Review its current source, then choose “Use current verified edition” for the new draft.',
              'L’édition de la convention a changé. Vérifiez la source actuelle, puis choisissez « Utiliser l’édition actuelle vérifiée » pour le nouveau brouillon.',
            ),
          )
        setPointer(next)
        notify.current?.(next)
      } catch (problem) {
        if (!controller.signal.aborted)
          setError(
            failureText(
              problem,
              t(
                'Source verification could not be confirmed.',
                'La vérification de la source n’a pas pu être confirmée.',
              ),
            ),
          )
      } finally {
        if (!controller.signal.aborted) setReading(false)
      }
    },
    [t],
  )
  useEffect(() => {
    const lifetime = new AbortController()
    if (initial)
      void Promise.resolve().then(() => {
        if (!lifetime.signal.aborted) return choose(initial.agreementId, initial)
      })
    return () => {
      lifetime.abort()
      read.current?.abort()
    }
  }, [choose, initial])
  return (
    <div className="space-y-2">
      <Select
        label={t('Recorded agreement source', 'Source enregistrée de la convention')}
        name="agreementChoice"
        value={selected}
        onChange={(id) => {
          void choose(id)
        }}
      >
        {initial && !list?.cbas.some((c) => c.id === initial.agreementId) && (
          <option value={initial.agreementId}>
            {t('Previously recorded edition', 'Édition déjà enregistrée')}
          </option>
        )}
        {list?.cbas.map((c) => (
          <option key={c.id} value={c.id}>
            {c.cbaNumber}: {c.title}
          </option>
        ))}
      </Select>
      <div className="flex flex-wrap gap-2">
        <Action
          disabled={page === 1}
          onClick={() => {
            setList(null)
            setPage((p) => p - 1)
          }}
        >
          {t('Previous agreements', 'Conventions précédentes')}
        </Action>
        <Action
          disabled={!list || page * 50 >= list.total}
          onClick={() => {
            setList(null)
            setPage((p) => p + 1)
          }}
        >
          {t('More agreements', 'Autres conventions')}
        </Action>
        <Action
          disabled={!selected || reading}
          onClick={() => {
            void choose(selected)
          }}
        >
          {t('Use current verified edition', 'Utiliser l’édition actuelle vérifiée')}
        </Action>
      </div>
      {reading && (
        <p role="status">
          {t('Checking the recorded source…', 'Vérification de la source enregistrée…')}
        </p>
      )}
      {pointer && (
        <p className="text-sm">
          {t('Recorded agreement version', 'Version enregistrée de la convention')}{' '}
          {pointer.version}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <input type="hidden" name="agreementId" value={pointer?.agreementId ?? ''} />
      <input type="hidden" name="agreementVersion" value={pointer?.version ?? ''} />
      <input type="hidden" name="agreementHash" value={pointer?.documentHash ?? ''} />
    </div>
  )
}
