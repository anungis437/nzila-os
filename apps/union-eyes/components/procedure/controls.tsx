'use client'
import { useCallback, useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react'
import { useLocale } from 'next-intl'
import { ZodError } from 'zod'
import { ProcedureRequestError } from '@/lib/procedural-rules/client/model'
import { failureText } from '@/lib/client/api-envelope'
export const control = 'w-full rounded border border-input bg-background px-3 py-2 text-sm'
export function useProcedureWords() {
  const locale = useLocale()
  return useCallback((en: string, fr: string) => (locale.startsWith('fr') ? fr : en), [locale])
}
export function Field({
  label,
  name,
  required,
  type = 'text',
  value,
  ...rest
}: {
  label: string
  name: string
  required?: boolean
  type?: string
  value?: string | number
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value'>) {
  return (
    <label className="block space-y-1 text-sm">
      <span>{label}</span>
      <input
        className={control}
        name={name}
        required={required}
        type={type}
        defaultValue={value}
        {...rest}
      />
    </label>
  )
}
export function Area({
  label,
  name,
  value = '',
  required = false,
}: {
  label: string
  name: string
  value?: string
  required?: boolean
}) {
  return (
    <label className="block space-y-1 text-sm">
      <span>{label}</span>
      <textarea className={control} name={name} defaultValue={value} required={required} rows={3} />
    </label>
  )
}
export function Select({
  label,
  name,
  children,
  required = false,
  value,
  onChange,
  defaultValue = '',
}: {
  label: string
  name: string
  children: ReactNode
  required?: boolean
  value?: string
  onChange?: (value: string) => void
  defaultValue?: string
}) {
  const t = useProcedureWords()
  return (
    <label className="block space-y-1 text-sm">
      <span>{label}</span>
      <select
        className={control}
        name={name}
        required={required}
        {...(value === undefined ? { defaultValue } : { value })}
        onChange={(e) => onChange?.(e.target.value)}
      >
        <option value="">{t('Choose…', 'Choisir…')}</option>
        {children}
      </select>
    </label>
  )
}
export function Check({
  label,
  name,
  value,
  checked,
}: {
  label: string
  name: string
  value?: string | number
  checked?: boolean
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input className="mt-1" type="checkbox" name={name} value={value} defaultChecked={checked} />
      <span>{label}</span>
    </label>
  )
}
export function Action({
  children,
  onClick,
  disabled = false,
  type = 'button',
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  type?: 'button' | 'submit'
}) {
  return (
    <button
      type={type}
      className="rounded border px-3 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 disabled:opacity-50"
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  )
}
export function Form({
  children,
  busy,
  onSubmit,
}: {
  children: ReactNode
  busy: boolean
  onSubmit: (data: FormData) => void
}) {
  return (
    <form
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        onSubmit(new FormData(event.currentTarget))
      }}
    >
      <fieldset disabled={busy} className="space-y-4">
        {children}
      </fieldset>
    </form>
  )
}
export function useProcedureOperation() {
  const t = useProcedureWords()
  const current = useRef<AbortController | null>(null)
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [requiresReload, setRequiresReload] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => () => current.current?.abort(), [])
  async function run(
    task: (signal: AbortSignal, accepted: () => void) => Promise<void>,
    readOnly = false,
  ) {
    if (running.current || (requiresReload && !readOnly)) return
    const controller = new AbortController()
    current.current = controller
    running.current = true
    setBusy(true)
    setError(null)
    setNotice(null)
    let written = false
    try {
      await task(controller.signal, () => {
        written = true
      })
      if (!controller.signal.aborted) {
        if (readOnly) setRequiresReload(false)
        setNotice(
          readOnly
            ? t(
                'Records reloaded from the server. Review them before continuing.',
                'Données rechargées depuis le serveur. Vérifiez-les avant de continuer.',
              )
            : t('Saved and read back from the server.', 'Enregistré et relu depuis le serveur.'),
        )
      }
    } catch (problem) {
      if (!controller.signal.aborted) {
        const uncertain =
          written || (problem instanceof ProcedureRequestError && problem.requiresReload)
        if (uncertain) setRequiresReload(true)
        setError(
          uncertain
            ? t(
                'The change could not be fully confirmed. Reload and review the latest records before making another change.',
                'La modification n’a pas pu être entièrement confirmée. Rechargez et vérifiez les données avant une autre modification.',
              )
            : problem instanceof ZodError
              ? t(
                  'Check the required fields, dates, scope and source choices. No change was submitted.',
                  'Vérifiez les champs requis, les dates, la portée et les sources. Aucune modification n’a été soumise.',
                )
              : failureText(
                  problem,
                  t(
                    'The records could not be read. Reload before continuing.',
                    'Les données n’ont pas pu être lues. Rechargez avant de continuer.',
                  ),
                ),
        )
      }
    } finally {
      running.current = false
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return {
    busy,
    requiresReload,
    run,
    reconcile: (task: (signal: AbortSignal) => Promise<void>) => run(task, true),
    feedback: (
      <div aria-live="polite">
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    ),
  }
}
