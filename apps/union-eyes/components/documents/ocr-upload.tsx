'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  OCR_MIME_TYPES,
  OCR_PRIVACY_LABELS,
  assessUpload,
  interpretOcr,
  ocrCopy,
  interpretTranscriptSave,
  type OcrPrivacyLabel,
} from '@/lib/documents/ocr-intake'

import { useOrganizationId } from '@/lib/hooks/use-organization'
import {
  submitRepositoryDocumentFile,
  retryRepositoryDocumentFile,
  type PendingRepositoryDocumentFile,
} from '@/lib/documents/document-repository-client'

type IntakeStatus =
  | 'pending'
  | 'uploading'
  | 'saved'
  | 'processing'
  | 'review'
  | 'unavailable'
  | 'error'
  | 'cancelled'

interface OCRFile {
  id: string
  file: File
  status: IntakeStatus
  progress: number
  documentId?: string
  pendingDocument?: PendingRepositoryDocumentFile
  acceptedDocument?: { id: string; versionId: string }
  extractedText?: string
  revisionNo?: number | null
  correction?: string
  notice?: string
  privacyLabel?: string
}

interface OCRUploadProps {
  onUploadComplete?: (files: OCRFile[]) => void
  organizationId: string
  folderId?: string
  maxFiles?: number
  acceptedFormats?: string[]
  autoProcessOCR?: boolean
}

export function OCRUpload(props: OCRUploadProps) {
  const current = useOrganizationId(),
    t = useTranslations('documentsPage.repository')
  if (current !== props.organizationId) return <p role="alert">{t('contextChanged')}</p>
  return <OCRWorkspace key={props.organizationId} {...props} />
}
function OCRWorkspace({
  onUploadComplete,
  folderId,
  maxFiles = 10,
  acceptedFormats,
  autoProcessOCR = true,
}: OCRUploadProps) {
  const locale = useLocale()
  const copy = useMemo(() => ocrCopy(locale), [locale])
  const receiptCopy = useTranslations('documentsPage.repository')
  const [label, setLabel] = useState<OcrPrivacyLabel | ''>('')
  const [files, setFiles] = useState<OCRFile[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const inFlight = useRef(new Set<string>())
  const controllers = useRef(new Map<string, AbortController>())
  const lifetime = useRef(true)
  useEffect(() => {
    lifetime.current = true
    const activeControllers = controllers.current,
      activeKeys = inFlight.current
    return () => {
      lifetime.current = false
      for (const controller of activeControllers.values()) controller.abort()
      activeControllers.clear()
      activeKeys.clear()
    }
  }, [])
  const accept = (acceptedFormats ?? [...OCR_MIME_TYPES]).join(',')

  const update = (id: string, patch: Partial<OCRFile>) => {
    if (!lifetime.current) return
    setFiles((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    )
  }

  const requestOcr = async (entry: OCRFile, documentId: string, signal: AbortSignal) => {
    update(entry.id, { status: 'processing', progress: 85, notice: copy.processing, documentId })
    const ocrResponse = await fetch(`/api/documents/${documentId}/ocr`, { method: 'POST', signal })
    const ocrBody = await ocrResponse.json().catch(() => null)
    const extraction = interpretOcr(ocrResponse.status, ocrBody)
    if (extraction.kind === 'review') {
      update(entry.id, {
        status: 'review',
        progress: 100,
        documentId,
        extractedText: extraction.text,
        revisionNo: extraction.revisionNo,
        correction: extraction.text,
        notice: extraction.text ? copy.review : copy.noText,
      })
      return
    }
    if (extraction.kind === 'unavailable') {
      update(entry.id, { status: 'unavailable', documentId, notice: copy.unavailable })
      return
    }
    update(entry.id, {
      status: 'error',
      documentId,
      notice: extraction.kind === 'denied' ? copy.denied : copy.failed,
    })
  }

  const saveCorrection = async (entry: OCRFile) => {
    if (!entry.documentId || !entry.revisionNo || !entry.correction) {
      update(entry.id, { notice: copy.transcriptFailed })
      return
    }
    try {
      const response = await fetch(`/api/documents/${entry.documentId}/transcript`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'draft',
          expectedRevisionNo: entry.revisionNo,
          text: entry.correction,
        }),
      })
      const result = interpretTranscriptSave(
        response.status,
        await response.json().catch(() => null),
      )
      if (result.kind === 'saved')
        update(entry.id, { revisionNo: result.revisionNo, notice: copy.transcript })
      else
        update(entry.id, {
          notice:
            result.kind === 'stale'
              ? copy.transcriptStale
              : result.kind === 'denied'
                ? copy.transcriptDenied
                : copy.transcriptFailed,
        })
    } catch {
      update(entry.id, { notice: copy.transcriptFailed })
    }
  }

  const run = async (entry: OCRFile, privacyLabel: OcrPrivacyLabel) => {
    const key = `${entry.file.name}:${entry.file.size}`
    if (inFlight.current.has(key)) {
      update(entry.id, { status: 'error', notice: copy.duplicate })
      return
    }
    const assessment = assessUpload(entry.file)
    if (!assessment.ok) {
      const reason =
        assessment.reason === 'oversize'
          ? copy.oversize
          : assessment.reason === 'empty'
            ? copy.empty
            : copy.unsupported
      update(entry.id, { status: 'error', notice: reason })
      return
    }

    inFlight.current.add(key)
    const controller = new AbortController()
    controllers.current.set(entry.id, controller)
    let retained = entry.pendingDocument,
      accepted = entry.acceptedDocument,
      verified = false
    try {
      update(entry.id, {
        status: 'uploading',
        progress: entry.pendingDocument ? 70 : 20,
        notice: entry.pendingDocument ? receiptCopy('createPending') : copy.uploading,
        privacyLabel,
      })
      const fetchBound = (url: string, init?: RequestInit) =>
        fetch(url, { ...init, signal: controller.signal })
      const result =
        entry.pendingDocument && entry.acceptedDocument
          ? {
              accepted: true,
              denial: null,
              pendingDocument: entry.pendingDocument,
              document: entry.acceptedDocument,
            }
          : entry.pendingDocument
            ? await retryRepositoryDocumentFile(entry.pendingDocument, fetchBound)
            : await submitRepositoryDocumentFile(
                entry.file,
                { title: entry.file.name, documentType: 'ocr_upload', privacyLabel },
                fetchBound,
                (pending) => {
                  retained = pending
                  update(entry.id, { pendingDocument: pending, privacyLabel })
                },
              )
      if (!lifetime.current) return
      if (!result.accepted || !result.document) {
        update(entry.id, {
          status: controller.signal.aborted ? 'cancelled' : 'error',
          pendingDocument: result.pendingDocument ?? entry.pendingDocument,
          notice: result.pendingDocument
            ? receiptCopy('createUnconfirmed')
            : controller.signal.aborted
              ? copy.cancelled
              : copy.failed,
        })
        return
      }
      accepted = result.document
      retained = result.pendingDocument
      update(entry.id, { pendingDocument: retained, acceptedDocument: accepted })
      const readbackResponse = await fetchBound(`/api/documents/repository/${result.document.id}`, {
        cache: 'no-store',
      })
      const readback = await readbackResponse.json().catch(() => null),
        detail = readback?.data
      if (!lifetime.current) return
      if (
        !readbackResponse.ok ||
        readback?.success !== true ||
        detail?.id !== result.document.id ||
        !Array.isArray(detail.versions) ||
        !detail.versions.some(
          (version: { id?: unknown }) => version.id === result.document!.versionId,
        )
      ) {
        update(entry.id, { status: 'error', notice: receiptCopy('createReadbackFailed') })
        return
      }
      verified = true
      retained = undefined
      const saved: OCRFile = {
        ...entry,
        status: 'saved',
        progress: 70,
        documentId: result.document.id,
        pendingDocument: undefined,
        acceptedDocument: undefined,
        privacyLabel,
        notice: copy.saved,
      }
      update(entry.id, saved)
      onUploadComplete?.([{ ...saved }])

      if (!autoProcessOCR) return
      await requestOcr(entry, result.document.id, controller.signal)
    } catch (error) {
      if (!lifetime.current) return
      const aborted =
        controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')
      update(entry.id, {
        status: aborted ? 'cancelled' : 'error',
        notice: verified
          ? aborted
            ? copy.cancelled
            : copy.failed
          : accepted
            ? receiptCopy('createReadbackFailed')
            : retained
              ? receiptCopy('createUnconfirmed')
              : aborted
                ? copy.cancelled
                : copy.failed,
      })
    } finally {
      inFlight.current.delete(key)
      controllers.current.delete(entry.id)
    }
  }

  const acceptFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return
    if (!label) {
      setNotice(copy.chooseClassification)
      return
    }
    const candidates = Array.from(list)
    const selected = candidates.filter(
      (file) =>
        !files.some(
          (entry) =>
            entry.pendingDocument && entry.file.name === file.name && entry.file.size === file.size,
        ),
    )
    const retained = selected.length !== candidates.length
    if (!selected.length) {
      setNotice(receiptCopy('createPending'))
      return
    }
    if (files.length + selected.length > maxFiles) {
      setNotice(copy.unsupported)
      return
    }
    const privacyLabel = label
    const additions = selected.map((file) => ({
      id: `${file.name}-${file.size}-${crypto.randomUUID()}`,
      file,
      status: 'pending' as const,
      progress: 0,
    }))
    setFiles((current) => [...current, ...additions])
    setNotice(retained ? receiptCopy('createPending') : null)
    for (const entry of additions) void run(entry, privacyLabel)
  }

  return (
    <section className="flex flex-col gap-3" data-testid="ocr-upload">
      <h2 className="text-lg font-semibold">{copy.title}</h2>
      <p className="text-sm text-muted-foreground">{copy.limitation}</p>
      {folderId ? <p className="text-sm">{copy.folder}</p> : null}
      {notice ? (
        <p role="alert" data-testid="ocr-notice">
          {notice}
        </p>
      ) : null}
      <label className="flex flex-col gap-1 text-sm">
        {copy.classification}
        <select
          aria-label={copy.classification}
          value={label}
          onChange={(event) => setLabel(event.target.value as OcrPrivacyLabel | '')}
          className="rounded border px-3 py-2"
        >
          <option value="">{copy.chooseClassification}</option>
          {OCR_PRIVACY_LABELS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
      <div
        className="rounded border border-dashed p-4"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault()
          acceptFiles(event.dataTransfer.files)
        }}
      >
        <input
          aria-label={copy.choose}
          type="file"
          accept={accept}
          capture="environment"
          multiple
          onChange={(event) => {
            acceptFiles(event.target.files)
            event.target.value = ''
          }}
        />
      </div>
      {files.map((entry) => (
        <article key={entry.id} className="rounded border p-3">
          <h3 className="font-medium">{entry.file.name}</h3>
          <p className="text-sm">{entry.privacyLabel ?? '-'}</p>
          {entry.documentId ? <p className="text-sm">{copy.saved}</p> : null}
          <p className="text-sm" data-testid={`ocr-status-${entry.file.name}`}>
            {entry.notice ?? entry.status}
          </p>
          {entry.status === 'review' && (
            <>
              <p className="text-sm">{entry.extractedText ? copy.review : copy.noText}</p>
              <Textarea
                aria-label={copy.save}
                value={entry.correction ?? ''}
                onChange={(event) => update(entry.id, { correction: event.target.value })}
              />
              <Button type="button" variant="outline" onClick={() => void saveCorrection(entry)}>
                {copy.save}
              </Button>
            </>
          )}
          {(entry.status === 'uploading' || entry.status === 'processing') && (
            <Button
              type="button"
              variant="outline"
              onClick={() => controllers.current.get(entry.id)?.abort()}
            >
              {copy.cancel}
            </Button>
          )}
          {(entry.documentId || entry.pendingDocument) &&
            entry.status !== 'processing' &&
            entry.status !== 'uploading' && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (entry.pendingDocument) {
                    const frozen = entry.pendingDocument.input.privacyLabel
                    if ((OCR_PRIVACY_LABELS as readonly string[]).includes(frozen))
                      void run(entry, frozen as OcrPrivacyLabel)
                    return
                  }
                  if (!entry.documentId) {
                    if (!label) return
                    void run(entry, label)
                    return
                  }
                  const controller = new AbortController()
                  controllers.current.set(entry.id, controller)
                  void requestOcr(entry, entry.documentId, controller.signal)
                    .catch((error: unknown) => {
                      if (error instanceof DOMException && error.name === 'AbortError') {
                        update(entry.id, {
                          status: 'cancelled',
                          documentId: entry.documentId,
                          notice: copy.cancelled,
                        })
                        return
                      }
                      update(entry.id, {
                        status: 'error',
                        documentId: entry.documentId,
                        notice: copy.failed,
                      })
                    })
                    .finally(() => controllers.current.delete(entry.id))
                }}
              >
                {entry.pendingDocument ? receiptCopy('retryCreate') : copy.retry}
              </Button>
            )}
        </article>
      ))}
    </section>
  )
}
