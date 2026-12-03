'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import {
  inboundAdminRequest,
  InboundAdminRequestError,
  sourceRecordFromFile,
  confirmedReceipt,
} from '@/lib/integrations/inbound/admin-client'
import type { readInboundSource } from '@/lib/integrations/inbound/admin-read-model'
import {
  INBOUND_CASE_TYPES,
  INBOUND_CASE_PRIORITIES,
} from '@/lib/integrations/inbound/inbound-case-contract'
import { isUuid } from '@/lib/page-data/uuid'

type Overview = NonNullable<Awaited<ReturnType<typeof readInboundSource>>>
type Choice = { id: string; sourceKey: string; status: string }
const TARGETS = [
  'externalCaseId',
  'title',
  'description',
  'type',
  'priority',
  'filedDate',
  'memberExternalId',
] as const
const initialFields = {
  externalCaseId: 'id',
  title: 'title',
  description: 'description',
  type: 'type',
  priority: 'priority',
  filedDate: 'filed_date',
  memberExternalId: 'member_id',
}
const PREFIX = '/api/admin/integrations/inbound'

export function InboundIntegrationConsole() {
  const t = useTranslations('inboundIntegrationAdmin')
  const [sources, setSources] = useState<Choice[] | null>(null)
  const [nextAfter, setNextAfter] = useState<string | null>(null)
  const [selected, setSelected] = useState('')
  const [overview, setOverview] = useState<Overview | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [receiptCursor, setReceiptCursor] = useState<string | null>(null)
  const [receiptStatus, setReceiptStatus] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [newSource, setNewSource] = useState('')
  const [schema, setSchema] = useState('v1')
  const [mappingName, setMappingName] = useState('')
  const [fields, setFields] = useState(initialFields)
  const [constants, setConstants] = useState({ type: '', priority: '' })
  const [version, setVersion] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [sourceRecord, setSourceRecord] = useState<Record<string, unknown> | null>(null)
  const recordGeneration = useRef(0)
  const [filename, setFilename] = useState('')
  const [eventReference, setEventReference] = useState('')
  const [preview, setPreview] = useState<{
    valid: boolean
    issues: Array<{ field: string; code: string }>
  } | null>(null)
  const [reviewReceipt, setReviewReceipt] = useState('')
  const [candidate, setCandidate] = useState<{ id: string; title: string } | null>(null)
  const [reason, setReason] = useState('')
  const current = overview?.source.sourceKey === selected ? overview : null
  const sourceChoices =
    current && !sources?.some((source) => source.sourceKey === current.source.sourceKey)
      ? [...(sources ?? []), current.source]
      : sources
  const mapping = current?.mappings.find((item) => item.version === Number(version))
  const active = current?.source.status === 'active'
  const sourcePath = `${PREFIX}/sources/${encodeURIComponent(selected)}`
  const showFailure = useCallback(
    (failure: unknown) =>
      setError(
        t(
          failure instanceof InboundAdminRequestError && failure.status === 501
            ? 'destinationUnavailable'
            : failure instanceof InboundAdminRequestError && [401, 403].includes(failure.status)
              ? 'denied'
              : failure instanceof InboundAdminRequestError && failure.status === 409
                ? 'conflict'
                : 'requestFailed',
        ),
      ),
    [t],
  )

  const chooseSource = (key: string) => {
    recordGeneration.current += 1
    setSelected(key)
    setVersion('')
    setReviewed(false)
    setSourceRecord(null)
    setFilename('')
    setEventReference('')
    setReceiptCursor(null)
    setReceiptStatus('')
    setPreview(null)
    setReviewReceipt('')
    setCandidate(null)
    setReason('')
    setError(null)
    setNotice(null)
  }

  useEffect(() => {
    const controller = new AbortController()
    inboundAdminRequest(`${PREFIX}/sources?limit=20`, undefined, controller.signal)
      .then((result) => {
        if (!Array.isArray(result.sources)) throw new InboundAdminRequestError(502)
        setSources(result.sources as Choice[])
        setNextAfter(typeof result.nextAfter === 'string' ? result.nextAfter : null)
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) showFailure(failure)
      })
    return () => controller.abort()
  }, [refresh, showFailure])

  useEffect(() => {
    if (!selected) return
    const controller = new AbortController()
    const query = new URLSearchParams({
      limit: '20',
      ...(receiptCursor ? { receipt_cursor: receiptCursor } : {}),
      ...(receiptStatus ? { receipt_status: receiptStatus } : {}),
    })
    inboundAdminRequest(
      `${PREFIX}/sources/${encodeURIComponent(selected)}/overview?${query}`,
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (
          !result.source ||
          !result.summary ||
          !Array.isArray(result.mappings) ||
          !Array.isArray(result.receipts) ||
          !Array.isArray(result.deliveries) ||
          !Array.isArray(result.events)
        )
          throw new InboundAdminRequestError(502)
        const observed = result as unknown as Overview
        setOverview(observed)
        setSources((prior) =>
          prior?.some((entry) => entry.sourceKey === observed.source.sourceKey)
            ? prior.map((entry) =>
                entry.sourceKey === observed.source.sourceKey ? observed.source : entry,
              )
            : [...(prior ?? []), observed.source],
        )
        setVersion((prior) =>
          observed.mappings.some((entry) => entry.version === Number(prior))
            ? prior
            : String(observed.mappings[0]?.version ?? ''),
        )
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setOverview(null)
          showFailure(failure)
        }
      })
    return () => controller.abort()
  }, [selected, refresh, receiptCursor, receiptStatus, showFailure])

  const act = async (work: () => Promise<string | null>, reload = true) => {
    if (busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const message = await work()
      setNotice(message)
      if (reload) setRefresh((value) => value + 1)
    } catch (failure) {
      showFailure(failure)
    } finally {
      setBusy(false)
    }
  }
  const check = (valid: boolean): void => {
    if (!valid) throw new InboundAdminRequestError(502)
  }
  const recordRequired = () => {
    if (!sourceRecord) throw new InboundAdminRequestError(400)
    return sourceRecord
  }

  const register = () =>
    act(async () => {
      const result = await inboundAdminRequest(`${PREFIX}/sources`, { source_key: newSource })
      check(isUuid(result.sourceId))
      chooseSource(newSource)
      setNewSource('')
      return t('sourceRegistered')
    })
  const publishMapping = () =>
    act(async () => {
      const rule = {
        name: mappingName,
        sourceEntityType: 'case_record',
        targetEntityType: 'case',
        fields: TARGETS.filter(
          (target) =>
            fields[target] || (target in constants && constants[target as keyof typeof constants]),
        ).map((target) => {
          const value = target in constants ? constants[target as keyof typeof constants] : ''
          return {
            sourceField: fields[target] || target,
            targetField: target,
            operation: value ? 'constant' : 'rename',
            config: value ? { value } : {},
            required: target !== 'memberExternalId',
          }
        }),
      }
      const result = await inboundAdminRequest(`${sourcePath}/mappings`, {
        source_schema_version: schema,
        rule,
      })
      check(
        Number.isInteger(result.version) &&
          Number(result.version) > 0 &&
          typeof result.ruleDigest === 'string' &&
          /^[a-f0-9]{64}$/.test(result.ruleDigest),
      )
      setVersion(String(result.version))
      setReviewed(false)
      setPreview(null)
      return t('mappingRecorded')
    })
  const previewRecord = () =>
    act(async () => {
      const result = await inboundAdminRequest(`${sourcePath}/mappings/${version}/preview`, {
        source_record: recordRequired(),
      })
      check(
        typeof result.valid === 'boolean' &&
          result.mappingVersion === Number(version) &&
          result.ruleDigest === mapping?.ruleDigest &&
          Array.isArray(result.issues),
      )
      setPreview(
        result as unknown as { valid: boolean; issues: Array<{ field: string; code: string }> },
      )
      return t('previewOnly')
    }, false)
  const adopt = () =>
    act(async () => {
      const result = await inboundAdminRequest(`${sourcePath}/mappings/${version}/adopt`, {})
      check(result.adopted === true)
      setReviewed(false)
      return t('adopted')
    })
  const deliver = () =>
    act(async () => {
      const result = await inboundAdminRequest(`${sourcePath}/deliveries`, {
        idempotency_key: eventReference,
        source_schema_version: mapping?.sourceSchemaVersion,
        expected_mapping_version: Number(version),
        payload: recordRequired(),
      })
      check(confirmedReceipt(result))
      return t('receiptRecorded', {
        status: t(`status.${String(result.status)}`),
        version: String(result.mappingVersion),
      })
    })
  const drain = () =>
    act(async () => {
      const result = await inboundAdminRequest(`${PREFIX}/deliveries/execute`, {
        source_key: selected,
        limit: 20,
      })
      check(Number.isInteger(result.executed) && Number.isInteger(result.pending))
      return t('drained', { settled: Number(result.executed), pending: Number(result.pending) })
    })
  const publishEvents = () =>
    act(async () => {
      const result = await inboundAdminRequest(`${sourcePath}/events/publish`, { limit: 20 })
      check(
        Number.isInteger(result.published) &&
          Number.isInteger(result.failed) &&
          Number.isInteger(result.uncertain),
      )
      return t('publicationObserved', {
        published: Number(result.published),
        failed: Number(result.failed),
        uncertain: Number(result.uncertain),
      })
    })
  const findCandidate = () =>
    act(async () => {
      const result = await inboundAdminRequest(
        `${PREFIX}/quarantine/${reviewReceipt}/candidate`,
        sourceRecord ? { source_record: sourceRecord } : {},
      )
      check(
        result.candidate === null ||
          (typeof result.candidate === 'object' &&
            result.candidate !== null &&
            'id' in result.candidate &&
            'title' in result.candidate),
      )
      setCandidate(result.candidate as { id: string; title: string } | null)
      return result.candidate ? t('candidateFound') : t('noCandidate')
    }, false)
  const resolve = (decision: 'approved' | 'rejected') =>
    act(async () => {
      const result = await inboundAdminRequest(`${PREFIX}/quarantine/${reviewReceipt}/resolve`, {
        decision,
        reason,
        ...(decision === 'approved'
          ? {
              target_case_id: candidate?.id,
              ...(sourceRecord ? { source_record: sourceRecord } : {}),
            }
          : {}),
      })
      check(result.resolved === true && result.decision === decision)
      setReviewReceipt('')
      setCandidate(null)
      setReason('')
      return t('decisionRecorded')
    })
  const retry = (receiptId: string) =>
    act(async () => {
      const result = await inboundAdminRequest(`${PREFIX}/receipts/${receiptId}/retry`, {
        source_record: recordRequired(),
      })
      check(confirmedReceipt(result))
      return t('receiptRecorded', {
        status: t(`status.${String(result.status)}`),
        version: String(result.mappingVersion),
      })
    })
  const revoke = () =>
    act(async () => {
      const result = await inboundAdminRequest(`${sourcePath}/revoke`, { reason })
      check(result.revoked === true)
      setReason('')
      return t('revoked')
    })

  return (
    <section
      id="inbound-sources"
      aria-labelledby="inbound-sources-title"
      className="space-y-5 rounded-lg border p-4 min-w-0"
    >
      <h2 id="inbound-sources-title" className="text-xl font-semibold">
        {t('title')}
      </h2>
      <p>{t('description')}</p>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <form
        className="flex flex-wrap gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          void register()
        }}
      >
        <label>
          {t('sourceKey')}
          <input
            className="block border rounded p-2"
            required
            pattern="[a-z0-9][a-z0-9._-]{0,99}"
            maxLength={100}
            value={newSource}
            onChange={(event) => setNewSource(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy || !newSource}>
          {t('register')}
        </Button>
      </form>
      <div className="flex flex-wrap gap-3 items-end">
        <label>
          {t('selectSource')}
          <select
            className="block border rounded p-2 max-w-full"
            value={selected}
            disabled={busy}
            onChange={(event) => chooseSource(event.target.value)}
          >
            <option value="">{t('choose')}</option>
            {sourceChoices?.map((source) => (
              <option key={source.id} value={source.sourceKey}>
                {source.sourceKey} — {t(`sourceStatus.${source.status}`)}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setError(null)
            setRefresh((value) => value + 1)
          }}
        >
          {t('reload')}
        </Button>
        {nextAfter && (
          <Button
            variant="outline"
            onClick={() =>
              void act(async () => {
                const result = await inboundAdminRequest(
                  `${PREFIX}/sources?limit=20&after=${encodeURIComponent(nextAfter)}`,
                )
                check(Array.isArray(result.sources))
                setSources((prior) => [...(prior ?? []), ...(result.sources as Choice[])])
                setNextAfter(typeof result.nextAfter === 'string' ? result.nextAfter : null)
                return null
              }, false)
            }
          >
            {t('moreSources')}
          </Button>
        )}
      </div>
      {sources?.length === 0 && <p>{t('noSources')}</p>}
      {current && (
        <>
          <h3 className="font-semibold">{t('observedState')}</h3>
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {current.summary &&
              Object.entries(current.summary).map(([key, value]) => (
                <div key={key}>
                  <dt>{t(`counts.${key}`)}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
          <details>
            <summary>{t('newMapping')}</summary>
            <form
              className="space-y-3 py-3"
              onSubmit={(event) => {
                event.preventDefault()
                void publishMapping()
              }}
            >
              <label className="block">
                {t('mappingName')}
                <input
                  className="block border p-2 rounded w-full"
                  required
                  maxLength={200}
                  value={mappingName}
                  onChange={(event) => setMappingName(event.target.value)}
                />
              </label>
              <label className="block">
                {t('schema')}
                <input
                  className="block border p-2 rounded"
                  required
                  maxLength={50}
                  value={schema}
                  onChange={(event) => setSchema(event.target.value)}
                />
              </label>
              {TARGETS.map((target) => (
                <div key={target} className="grid sm:grid-cols-2 gap-2">
                  <label>
                    {t(`fields.${target}`)}
                    <input
                      className="block border p-2 rounded w-full"
                      value={fields[target]}
                      onChange={(event) =>
                        setFields((prior) => ({ ...prior, [target]: event.target.value }))
                      }
                      maxLength={200}
                    />
                  </label>
                  {(target === 'type' || target === 'priority') && (
                    <label>
                      {t('constant')}
                      <select
                        className="block border p-2 rounded"
                        value={constants[target]}
                        onChange={(event) =>
                          setConstants((prior) => ({ ...prior, [target]: event.target.value }))
                        }
                      >
                        <option value="">{t('fromSource')}</option>
                        {(target === 'type' ? INBOUND_CASE_TYPES : INBOUND_CASE_PRIORITIES).map(
                          (value) => (
                            <option key={value} value={value}>
                              {t(`values.${value}`)}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                  )}
                </div>
              ))}
              <Button type="submit" disabled={busy || !active || !mappingName || !schema}>
                {t('recordMapping')}
              </Button>
            </form>
          </details>
          <label className="block">
            {t('mappingVersion')}
            <select
              className="block border p-2 rounded"
              value={version}
              disabled={busy}
              onChange={(event) => {
                setVersion(event.target.value)
                setReviewed(false)
                setPreview(null)
              }}
            >
              <option value="">{t('choose')}</option>
              {current.mappings.map((item) => (
                <option key={item.version} value={item.version}>
                  {item.version} · {item.sourceSchemaVersion} ·{' '}
                  {item.adoptedAt ? t('adoptedLabel') : t('reviewRequired')}
                </option>
              ))}
            </select>
          </label>
          {mapping && (
            <div className="space-y-3">
              <p className="break-all">
                {t('mappingReference')}: {mapping.ruleDigest}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <caption>{t('mappingReview')}</caption>
                  <thead>
                    <tr>
                      <th>{t('sourceField')}</th>
                      <th>{t('caseField')}</th>
                      <th>{t('method')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mapping.fields.map((field, index) => (
                      <tr key={index}>
                        <td>{field.sourceField}</td>
                        <td>{field.targetField}</td>
                        <td>
                          {field.operation}
                          {field.value ? `: ${field.value}` : ''}
                          {field.configRedacted ? ` · ${t('hiddenConfig')}` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!mapping.adoptedAt && (
                <>
                  <label className="block">
                    <input
                      type="checkbox"
                      checked={reviewed}
                      onChange={(event) => setReviewed(event.target.checked)}
                    />{' '}
                    {t('reviewConfirmation')}
                  </label>
                  <Button disabled={busy || !active || !reviewed} onClick={() => void adopt()}>
                    {t('adopt')}
                  </Button>
                </>
              )}
            </div>
          )}
          <div className="space-y-3">
            <label className="block">
              {t('sourceRecord')}
              <input
                className="block max-w-full"
                type="file"
                accept="application/json,.json"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  const generation = ++recordGeneration.current
                  setPreview(null)
                  setCandidate(null)
                  setSourceRecord(null)
                  setFilename('')
                  if (file && file.size > 0 && file.size <= 256 * 1024)
                    void file
                      .text()
                      .then((text) => {
                        if (generation !== recordGeneration.current) return
                        setSourceRecord(sourceRecordFromFile(text))
                        setFilename(file.name)
                        setError(null)
                      })
                      .catch(() => setError(t('invalidRecord')))
                  else if (file) setError(t('invalidRecord'))
                }}
              />
            </label>
            {filename && <p>{filename}</p>}
            <Button
              variant="outline"
              disabled={busy || !active || !sourceRecord || !mapping}
              onClick={() => void previewRecord()}
            >
              {t('preview')}
            </Button>
            {preview && (
              <div role="status">
                <p>{preview.valid ? t('previewValid') : t('previewInvalid')}</p>
                {preview.issues.map((issue, index) => (
                  <p key={index}>
                    {issue.field}: {issue.code}
                  </p>
                ))}
              </div>
            )}
            <label className="block">
              {t('eventReference')}
              <input
                className="block border p-2 rounded w-full"
                value={eventReference}
                onChange={(event) => setEventReference(event.target.value)}
                maxLength={255}
              />
            </label>
            <Button
              disabled={busy || !active || !sourceRecord || !eventReference || !mapping?.adoptedAt}
              onClick={() => void deliver()}
            >
              {t('submitRecord')}
            </Button>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" disabled={busy || !active} onClick={() => void drain()}>
              {t('processInbox')}
            </Button>
            <Button
              variant="outline"
              disabled={busy || !active}
              onClick={() => void publishEvents()}
            >
              {t('publishEvents')}
            </Button>
          </div>
          <p>{t('publicationBoundary')}</p>
          <div className="flex flex-wrap gap-3">
            <label>
              {t('receiptFilter')}
              <select
                className="block rounded border p-2"
                value={receiptStatus}
                onChange={(event) => {
                  setReceiptStatus(event.target.value)
                  setReceiptCursor(null)
                }}
              >
                <option value="">{t('allOutcomes')}</option>
                {['claimed', 'completed', 'rejected', 'quarantined', 'failed'].map((status) => (
                  <option key={status} value={status}>
                    {t(`status.${status}`)}
                  </option>
                ))}
              </select>
            </label>
            {receiptCursor && (
              <Button variant="outline" onClick={() => setReceiptCursor(null)}>
                {t('firstReceipts')}
              </Button>
            )}
            {current.receiptNextCursor && (
              <Button variant="outline" onClick={() => setReceiptCursor(current.receiptNextCursor)}>
                {t('olderReceipts')}
              </Button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption>{t('receiptsCaption')}</caption>
              <thead>
                <tr>
                  <th>{t('receipt')}</th>
                  <th>{t('mappingVersion')}</th>
                  <th>{t('outcome')}</th>
                  <th>{t('attempts')}</th>
                  <th>{t('action')}</th>
                </tr>
              </thead>
              <tbody>
                {current.receipts.map((receipt) => (
                  <tr key={receipt.id}>
                    <td title={receipt.id}>{receipt.id.slice(0, 8)}</td>
                    <td>{receipt.mappingVersion}</td>
                    <td>
                      {t(`status.${receipt.status}`)}
                      {receipt.reasonCode ? ` · ${receipt.reasonCode}` : ''}
                    </td>
                    <td>{receipt.attempts}</td>
                    <td>
                      {receipt.status === 'failed' && receipt.retryable && (
                        <Button
                          variant="outline"
                          disabled={busy || !sourceRecord || !active}
                          onClick={() => void retry(receipt.id)}
                        >
                          {t('retry')}
                        </Button>
                      )}
                      {receipt.status === 'quarantined' && !receipt.decision && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            setReviewReceipt(receipt.id)
                            setCandidate(null)
                            setReason('')
                          }}
                        >
                          {t('reviewQuarantine')}
                        </Button>
                      )}
                      {receipt.decision && t(`decision.${receipt.decision}`)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {reviewReceipt && (
            <fieldset className="border p-3 rounded space-y-3">
              <legend>{t('reviewQuarantine')}</legend>
              <p>{t('originalRequired')}</p>
              <Button variant="outline" disabled={busy} onClick={() => void findCandidate()}>
                {t('findCandidate')}
              </Button>
              {candidate && <p>{candidate.title}</p>}
              <label className="block">
                {t('reason')}
                <textarea
                  className="block w-full rounded border p-2"
                  value={reason}
                  maxLength={1000}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <div className="flex flex-wrap gap-3">
                <Button
                  disabled={busy || !candidate || !reason.trim()}
                  onClick={() => void resolve('approved')}
                >
                  {t('approve')}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !reason.trim()}
                  onClick={() => void resolve('rejected')}
                >
                  {t('reject')}
                </Button>
              </div>
            </fieldset>
          )}
          <details>
            <summary>{t('deliveryState')}</summary>
            <ul>
              {current.deliveries.map((delivery) => (
                <li key={delivery.id}>
                  {delivery.id.slice(0, 8)} · {delivery.status} ·{' '}
                  {delivery.receiptId?.slice(0, 8) ?? t('noReceipt')}
                </li>
              ))}
            </ul>
            <ul>
              {current.events.map((event) => (
                <li key={event.id}>
                  {event.id.slice(0, 8)} ·{' '}
                  {event.publishedAt ? t('acknowledged') : t('pendingPublication')}
                </li>
              ))}
            </ul>
          </details>
          <details>
            <summary>{t('revokeSource')}</summary>
            <label>
              {t('reason')}
              <textarea
                className="block border rounded p-2 w-full"
                value={reason}
                maxLength={1000}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            <Button
              variant="destructive"
              disabled={busy || !active || !reason.trim()}
              onClick={() => void revoke()}
            >
              {t('revokeSource')}
            </Button>
          </details>
          <p>{t('boundedResults', { limit: current.limit })}</p>
        </>
      )}
    </section>
  )
}
