'use client'
import { repositoryVersionReadback } from '@/lib/documents/repository-version-readback'

/**
 * DocumentsConsole — full document management UI (client component).
 * Extracted from documents/page.tsx so the page can be a server component.
 * Operational-only; the demo experience lives in `@nzila/union-eyes-demo`.
 */

import * as React from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Plus, Upload, Shield } from 'lucide-react'
import {
  DocumentLibraryBrowser,
  type DocumentItem,
} from '@/components/documents/document-library-browser'
import {
  DocumentVersionControl,
  type DocumentVersion,
} from '@/components/documents/document-version-control'
import {
  DocumentTemplateManager,
  type DocumentTemplate,
} from '@/components/documents/document-template-manager'
import {
  DocumentSearchAdvanced,
  type SavedSearch,
  type SearchFilters,
} from '@/components/documents/document-search-advanced'
import { DocumentBulkOperations } from '@/components/documents/document-bulk-operations'
import { DocumentRetentionPolicy } from '@/components/documents/document-retention-policy'
import { OCRUpload } from '@/components/documents/ocr-upload'
import { browserCopy } from '@/lib/documents/browser-repository'
import { useOrganizationId } from '@/lib/hooks/use-organization'
import {
  canonicalShareUnavailable,
  denialForBulkOutcome,
  formatBulkSummary,
  journeyCopy,
  type BulkDownloadReport,
  type JourneyDenial,
} from '@/lib/documents/canonical-journey'
import {
  listDenied,
  repositoryRows,
  requestAuthorizedDownload,
  requestBulkDownload,
  submitDocumentVersionFile,
  retryDocumentVersion,
  type PendingDocumentVersion,
  submitRepositoryDocumentFile,
  retryRepositoryDocumentFile,
  type PendingRepositoryDocumentFile,
  type RepositoryFileMetadata,
} from '@/lib/documents/document-repository-client'

type RepositoryDocumentRow = {
  id: string
  title?: string | null
  name?: string | null
  filename?: string | null
  documentType?: string | null
  privacyLabel?: string | null
  uploadedBy?: string | null
  uploadedByName?: string | null
  createdAt?: string | Date | null
  updatedAt?: string | Date | null
  fileUrl?: string | null
  fileSize?: number | null
  linkedEntityType?: string | null
  linkedEntityId?: string | null
}

type RepositoryDetailResponse = RepositoryDocumentRow & {
  versions?: Array<{
    id: string
    versionNo: number
    uploadedAt: string | Date
    uploadedBy?: string | null
    uploadedByName?: string | null
    contentHash: string
  }>
}

function toDate(value: string | Date | null | undefined): Date {
  if (value instanceof Date) return value
  return value ? new Date(value) : new Date()
}

function toRepositoryDocumentItem(row: RepositoryDocumentRow): DocumentItem {
  const name = row.title ?? row.name ?? row.filename ?? row.id
  const labels = [row.documentType, row.privacyLabel].filter(Boolean) as string[]

  return {
    id: row.id,
    name,
    type: 'file',
    mimeType: row.documentType ?? undefined,
    size: row.fileSize ?? undefined,
    createdAt: toDate(row.createdAt),
    updatedAt: toDate(row.updatedAt),
    ...(row.uploadedByName
      ? { createdBy: { id: row.uploadedBy ?? row.uploadedByName, name: row.uploadedByName } }
      : {}),
    parentId: null,
    path: [],
    starred: false,
    tags: labels,
    permissions: {
      canView: true,
      canEdit: false,
      canDelete: false,
      canShare: false,
    },
  }
}

function toVersionView(
  version: NonNullable<RepositoryDetailResponse['versions']>[number],
  isCurrent: boolean,
): DocumentVersion {
  return {
    id: version.id,
    versionNumber: version.versionNo,
    createdAt: toDate(version.uploadedAt),
    ...(version.uploadedByName
      ? {
          createdBy: {
            id: version.uploadedBy ?? version.uploadedByName,
            name: version.uploadedByName,
          },
        }
      : {}),
    contentHash: version.contentHash,
    isCurrent,
    downloadUrl: '',
  }
}

export function DocumentsConsole() {
  const organizationId = useOrganizationId()
  return (
    <DocumentsWorkspace key={organizationId ?? 'no-organization'} organizationId={organizationId} />
  )
}
function DocumentsWorkspace({ organizationId }: { organizationId: string | null }) {
  const t = useTranslations('documentsPage'),
    locale = useLocale(),
    copy = journeyCopy(locale)
  const [notice, setNotice] = React.useState<JourneyDenial | 'saved' | null>(null)
  const [activeTab, setActiveTab] = React.useState('library')
  const [selectedDocumentId, setSelectedDocumentId] = React.useState<string | null>(null)
  const [selectedDocument, setSelectedDocument] = React.useState<RepositoryDetailResponse | null>(
    null,
  )
  const [selectedDocumentVersions, setSelectedDocumentVersions] = React.useState<DocumentVersion[]>(
    [],
  )
  const [selectedLibraryItems, setSelectedLibraryItems] = React.useState<DocumentItem[]>([])
  const [selectionResetSignal, setSelectionResetSignal] = React.useState(0)
  const [repoDocs, setRepoDocs] = React.useState<RepositoryDocumentRow[]>([])
  const [query, setQuery] = React.useState('')
  const [label, setLabel] = React.useState('')
  const [savedSearches, setSavedSearches] = React.useState<SavedSearch[]>([])
  const [bulkReport, setBulkReport] = React.useState<BulkDownloadReport | null>(null)
  const [filters, setFilters] = React.useState<SearchFilters>({ query: '' })
  const [loading, setLoading] = React.useState(false)
  const [uploading, setUploading] = React.useState(false)
  const [versioning, setVersioning] = React.useState(false)
  const [pendingVersion, setPendingVersion] = React.useState<PendingDocumentVersion | null>(null)
  const versionFileInput = React.useRef<HTMLInputElement>(null)
  const versionTarget = React.useRef<{ documentId: string; expectedVersionNo?: number } | null>(
    null,
  )
  const [detailLoading, setDetailLoading] = React.useState(false)
  const scope = JSON.stringify([organizationId ?? null, locale])
  const [loadedScope, setLoadedScope] = React.useState(scope)
  const activeScope = React.useRef(scope)
  const mounted = React.useRef(false)
  const listRead = React.useRef<AbortController | null>(null)
  const detailRead = React.useRef<AbortController | null>(null)
  const listRevision = React.useRef(0)
  const detailRevision = React.useRef(0)
  const [uploadPayload, setUploadPayload] = React.useState<RepositoryFileMetadata>({
    title: '',
    documentType: 'evidence',
    privacyLabel: 'team_confidential',
  })
  const [uploadFile, setUploadFile] = React.useState<File | null>(null)
  const [pendingDocument, setPendingDocument] =
    React.useState<PendingRepositoryDocumentFile | null>(null)
  const [createError, setCreateError] = React.useState<string | null>(null)
  const newFileInput = React.useRef<HTMLInputElement>(null),
    createBusy = React.useRef(false)
  const createScope = React.useRef(organizationId)
  React.useEffect(() => {
    createScope.current = organizationId
    return () => {
      createScope.current = null
    }
  }, [organizationId])

  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      listRead.current?.abort()
      detailRead.current?.abort()
    }
  }, [])
  React.useEffect(() => {
    activeScope.current = scope
    return () => {
      listRead.current?.abort()
      detailRead.current?.abort()
    }
  }, [scope])

  const loadRepository = React.useCallback(async (nextFilters: SearchFilters = filters) => {
    if (!mounted.current || activeScope.current !== scope) return;
    listRead.current?.abort(); detailRead.current?.abort(); detailRevision.current++;
    const controller = new AbortController(); listRead.current = controller;
    const revision = ++listRevision.current;
    const current = () => mounted.current && !controller.signal.aborted && revision === listRevision.current && activeScope.current === scope;
    setLoading(true);
    setLoadedScope(scope); setRepoDocs([]); setSelectedLibraryItems([]); setSelectionResetSignal(value => value + 1);
    setSelectedDocumentId(null); setSelectedDocument(null); setSelectedDocumentVersions([]); setDetailLoading(false); setBulkReport(null);
    try {
      const params = new URLSearchParams();
      if (nextFilters.query) params.set('keyword', nextFilters.query);
      if (nextFilters.fileTypes?.length) params.set('documentType', nextFilters.fileTypes[0] ?? '');
      if (nextFilters.owners?.length) params.set('uploader', nextFilters.owners[0] ?? '');
      if (nextFilters.dateFrom) params.set('from', nextFilters.dateFrom.toISOString());
      if (nextFilters.dateTo) params.set('to', nextFilters.dateTo.toISOString());
      if (nextFilters.tags?.length) params.set('label', nextFilters.tags[0] ?? '');
      const res = await fetch(`/api/documents/repository?${params.toString()}`, { signal: controller.signal });
      const json = await res.json();
      if (!current()) return;
      const denial = listDenied(res.status, json);
      if (denial) {
        setRepoDocs([]);
        setNotice(denial);
        return;
      }
      setRepoDocs(repositoryRows(json) as RepositoryDocumentRow[]);
      setNotice(value => value === 'list_unavailable' || value === 'read_unavailable' || value === 'unauthorized' ? null : value);
    } catch {
      if (current()) { setRepoDocs([]); setNotice('list_unavailable'); }
    } finally {
      if (current()) setLoading(false);
    }
  }, [filters, scope]);

  const loadDocumentDetails = React.useCallback(async (documentId: string) => {
    if (!mounted.current || activeScope.current !== scope) return;
    detailRead.current?.abort();
    const controller = new AbortController(); detailRead.current = controller;
    const revision = ++detailRevision.current, list = listRevision.current;
    const current = () => mounted.current && !controller.signal.aborted && revision === detailRevision.current && list === listRevision.current && activeScope.current === scope;
    setSelectedDocumentId(null); setSelectedDocument(null); setSelectedDocumentVersions([]); setDetailLoading(true);
    try {
      const res = await fetch(`/api/documents/repository/${documentId}`, { signal: controller.signal });
      const json: unknown = await res.json();
      if (!current()) return;
      if (!res.ok) {
        setSelectedDocument(null)
        setSelectedDocumentVersions([])
        setNotice(
          res.status === 401 || res.status === 403 || res.status === 404
            ? 'unauthorized'
            : 'list_unavailable',
        )
        return
      }
      const detail = (json && typeof json === 'object' && 'data' in json ? (json as { data: unknown }).data : json) as RepositoryDetailResponse | null;
      if (!detail || typeof detail !== 'object' || Array.isArray(detail) || detail.id !== documentId || !Array.isArray(detail.versions)
        || detail.versions.some(version => !version || typeof version.id !== 'string' || !Number.isSafeInteger(version.versionNo)
          || version.versionNo < 1 || typeof version.contentHash !== 'string' || !Number.isFinite(new Date(version.uploadedAt).getTime())))
        throw new Error('DOCUMENT_DETAIL_SHAPE');
      setSelectedDocumentId(documentId);
      setSelectedDocument(detail);
      const versions = detail.versions;
      setSelectedDocumentVersions(
        versions.map((version, index) => toVersionView(version, index === 0)),
      )
      setNotice(null)
      setActiveTab('library')
    } catch {
      if (current()) { setSelectedDocumentId(null); setSelectedDocument(null); setSelectedDocumentVersions([]); setNotice('read_unavailable'); }
    } finally {
      if (current()) setDetailLoading(false);
    }
  }, [scope]);

  const scopedRepoDocs = loadedScope === scope ? repoDocs : [];

  const repositoryItems = React.useMemo<DocumentItem[]>(() => {
    return (loadedScope === scope ? repoDocs : []).map((row) => toRepositoryDocumentItem(row));
  }, [repoDocs, loadedScope, scope]);

  const availableTags = React.useMemo(() => {
    return Array.from(
      new Set((loadedScope === scope ? repoDocs : []).flatMap((row) => [row.documentType, row.privacyLabel].filter(Boolean) as string[])),
    ).sort();
  }, [repoDocs, loadedScope, scope]);

  const availableUsers = React.useMemo(() => {
    const users = new Map<string, string>();
    for (const row of loadedScope === scope ? repoDocs : []) {
      if (row.uploadedBy && row.uploadedByName) users.set(row.uploadedBy, row.uploadedByName);
    }
    return Array.from(users, ([id, name]) => ({ id, name }));
  }, [repoDocs, loadedScope, scope]);

  const templateItems = React.useMemo<DocumentTemplate[]>(() => {
    return (loadedScope === scope ? repoDocs : [])
      .filter((document) => {
        const type = document.documentType?.toLowerCase() ?? ''
        return document.linkedEntityType === 'template_library' || type.includes('template')
      })
      .map((document) => ({
        id: document.id,
        name: document.title ?? document.name ?? document.filename ?? document.id,
        category: document.documentType ?? 'template',
        description: document.filename ?? undefined,
        createdAt: toDate(document.createdAt),
        updatedAt: toDate(document.updatedAt),
      }));
  }, [repoDocs, loadedScope, scope]);

  React.useEffect(() => {
    void loadRepository(filters);
    return () => listRead.current?.abort();
  }, [filters, loadRepository]);

  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem('documents:saved-searches')
      if (!raw) return
      const parsed = JSON.parse(raw) as SavedSearch[]
      if (Array.isArray(parsed)) {
        setSavedSearches(parsed)
      }
    } catch {
      // Ignore local parsing failures.
    }
  }, [])

  React.useEffect(() => {
    window.localStorage.setItem('documents:saved-searches', JSON.stringify(savedSearches))
  }, [savedSearches])

  const uploadDocument = async (retryOnly = false) => {
    if (
      createBusy.current ||
      !organizationId ||
      (retryOnly && !pendingDocument) ||
      (!retryOnly && (!uploadFile || pendingDocument))
    )
      return
    const scope = organizationId
    createBusy.current = true
    setUploading(true)
    setCreateError(null)
    try {
      const result = retryOnly
        ? await retryRepositoryDocumentFile(pendingDocument!)
        : await submitRepositoryDocumentFile(uploadFile!, uploadPayload)
      if (createScope.current !== scope) return
      setPendingDocument(result.pendingDocument ?? null)
      if (!result.accepted || !result.document) {
        if (result.pendingDocument) {
          setNotice(null)
          setCreateError(t('repository.createUnconfirmed'))
        } else setNotice(result.denial ?? 'upload_rejected')
        return
      }
      const response = await fetch(`/api/documents/repository/${result.document.id}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const readbackBody: unknown = await response.json().catch(() => null)
      const confirmed = response.ok && repositoryVersionReadback(readbackBody, result.document.id, result.document.versionId)
      if (createScope.current !== scope) return
      if (!confirmed) {
        setCreateError(t('repository.createReadbackFailed'))
        return
      }
      setPendingDocument(null)
      setUploadFile(null)
      if (newFileInput.current) newFileInput.current.value = ''
      setUploadPayload({ title: '', documentType: 'evidence', privacyLabel: 'team_confidential' })
      setNotice('saved')
      try {
        await loadRepository()
      } catch {
        setCreateError(t('repository.listRefreshFailed'))
      }
    } catch {
      if (createScope.current === scope) setCreateError(t('repository.createReadbackFailed'))
    } finally {
      if (createScope.current === scope) {
        setUploading(false)
        createBusy.current = false
      }
    }
  }

  const handleSearch = (search: SearchFilters) => {
    setFilters(search)
    setQuery(search.query)
  }

  const handleSaveSearch = (name: string, nextFilters: SearchFilters) => {
    setSavedSearches((previous) => {
      const existing = previous.find((item) => item.name.toLowerCase() === name.toLowerCase())
      if (existing) {
        return previous.map((item) =>
          item.id === existing.id
            ? { ...item, filters: nextFilters, usageCount: item.usageCount + 1 }
            : item,
        )
      }

      return [
        {
          id: `saved-${Date.now()}`,
          name,
          filters: nextFilters,
          usageCount: 1,
        },
        ...previous,
      ].slice(0, 10)
    })
  }

  const handleOpenDocument = (documentId: string) => {
    void loadDocumentDetails(documentId)
  }

  const openAuthorizedDownload = async (documentId: string) => {
    const revision = listRevision.current;
    const current = () => mounted.current && activeScope.current === scope && listRevision.current === revision;
    try {
      const result = await requestAuthorizedDownload(documentId);
      if (!current()) return;
      if (!result.downloadUrl) {
        setNotice(result.denial ?? 'unauthorized');
        return;
      }
      setNotice(null);
      window.open(result.downloadUrl, '_blank', 'noopener,noreferrer');
    } catch {
      if (current()) setNotice('read_unavailable');
    }
  };

  const handleDownloadDocument = (item: DocumentItem) => {
    void openAuthorizedDownload(item.id)
  }

  const handlePreviewDocument = (item: DocumentItem) => {
    void loadDocumentDetails(item.id)
  }

  const handleClearSelection = () => {
    setSelectionResetSignal((value) => value + 1)
    setSelectedLibraryItems([])
  }

  const handleRepositorySearch = () => {
    const nextFilters: SearchFilters = {
      ...filters,
      query,
      tags: label ? [label] : undefined,
    };
    setFilters(nextFilters);
  };

  const handleBulkDownload = async () => {
    if (selectedLibraryItems.length === 0) {
      setNotice('none_selected');
      return false;
    }

    setBulkReport(null);
    const revision = listRevision.current;
    const result = await requestBulkDownload(selectedLibraryItems.map((item) => item.id));
    if (!mounted.current || activeScope.current !== scope || listRevision.current !== revision) return false;
    if (!result.report) {
      setNotice(result.denial ?? 'bulk_unavailable');
      return false;
    }
    setNotice(null)
    setBulkReport(result.report)
    for (const item of result.report.items) {
      if (item.outcome === 'issued' && item.downloadUrl) {
        window.open(item.downloadUrl, '_blank', 'noopener,noreferrer')
      }
    }
    return result.report.items.some((item) => item.outcome === 'issued');
  };

  const handleBulkShare = async (_permission: string) => {
    canonicalShareUnavailable();
    setNotice('share_blocked');
    return false;
  };

  const uploadVersion = async (
    target: { documentId: string; expectedVersionNo?: number },
    file: File,
  ) => {
    setVersioning(true)
    try {
      const result = await submitDocumentVersionFile(
        target.documentId,
        file,
        target.expectedVersionNo,
      )
      if (!result.accepted) {
        setPendingVersion(result.pendingVersion ?? null)
        setNotice(result.denial ?? 'upload_rejected')
        return
      }
      setPendingVersion(null)
      setNotice('saved')
      await loadRepository()
      if (selectedDocumentId === target.documentId) await loadDocumentDetails(target.documentId)
    } finally {
      setVersioning(false)
    }
  }

  const appendVersion = (documentId: string) => {
    versionTarget.current = {
      documentId,
      expectedVersionNo:
        selectedDocumentId === documentId ? selectedDocumentVersions[0]?.versionNumber : undefined,
    }
    versionFileInput.current?.click()
  }

  const retryVersion = async () => {
    if (!pendingVersion) return
    setVersioning(true)
    try {
      const result = await retryDocumentVersion(pendingVersion)
      if (!result.accepted) {
        setNotice(result.denial ?? 'upload_rejected')
        return
      }
      setPendingVersion(null)
      setNotice('saved')
      await loadRepository()
      if (selectedDocumentId === pendingVersion.documentId)
        await loadDocumentDetails(pendingVersion.documentId)
    } finally {
      setVersioning(false)
    }
  }

  return (
    <div className="container mx-auto max-w-full py-4 sm:py-8 space-y-6">
      <input
        ref={versionFileInput}
        type="file"
        className="hidden"
        aria-label={t('repository.versionFile')}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          const target = versionTarget.current
          versionTarget.current = null
          if (file && target) void uploadVersion(target, file)
        }}
      />
      {notice && loadedScope === scope && (
        <p
          role="alert"
          data-testid="document-journey-notice"
          className="rounded-md border px-3 py-2 text-sm"
        >
          {notice === 'saved' ? copy.saved : copy[notice]}
        </p>
      )}
      {pendingVersion && (
        <Button variant="outline" disabled={versioning} onClick={() => void retryVersion()}>
          {t('repository.retryVersion')}
        </Button>
      )}
      {bulkReport && loadedScope === scope && (
        <div role="status" data-testid="document-bulk-report" className="rounded-md border px-3 py-2 text-sm">
          <p>{formatBulkSummary(copy, bulkReport)}</p>
          {bulkReport.items.some((item) => item.outcome !== 'issued') && (
            <ul className="mt-2 list-disc pl-5">
              {bulkReport.items
                .filter((item) => item.outcome !== 'issued')
                .map((item) => (
                  <li key={item.documentId}>
                    {selectedLibraryItems.find((candidate) => candidate.id === item.documentId)
                      ?.name ?? item.documentId}
                    {': '}
                    {copy[denialForBulkOutcome(item.outcome)]}
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
      {/* Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold">{t('header.title')}</h1>
          <p className="text-gray-600 mt-2">{t('header.description')}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setActiveTab('bulk')}>
            <Upload className="h-4 w-4 mr-2" />
            {t('header.bulkUpload')}
          </Button>
          <Button onClick={() => setActiveTab('repository')}>
            <Plus className="h-4 w-4 mr-2" />
            {t('header.uploadDocument')}
          </Button>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="repository">{t('tabs.repository')}</TabsTrigger>
          <TabsTrigger value="library">{t('tabs.library')}</TabsTrigger>
          <TabsTrigger value="search">{t('tabs.search')}</TabsTrigger>
          <TabsTrigger value="templates">{t('tabs.templates')}</TabsTrigger>
          <TabsTrigger value="retention">{t('tabs.retention')}</TabsTrigger>
          <TabsTrigger value="bulk">{t('tabs.bulk')}</TabsTrigger>
        </TabsList>

        <TabsContent value="repository" className="space-y-4">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            <Shield className="mr-1 inline h-4 w-4" />
            {t('repository.privacyNotice')}
          </div>

          <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('repository.searchPlaceholder')}
              className="rounded border px-3 py-2 text-sm md:col-span-2"
            />
            <select
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="rounded border px-3 py-2 text-sm"
            >
              <option value="">{t('repository.allLabels')}</option>
              <option value="public_internal">public_internal</option>
              <option value="team_confidential">team_confidential</option>
              <option value="lro_confidential">lro_confidential</option>
              <option value="privileged">privileged</option>
              <option value="case_restricted">case_restricted</option>
              <option value="highly_sensitive">highly_sensitive</option>
            </select>
            <Button
              variant="outline"
              onClick={() => void handleRepositorySearch()}
              disabled={loading}
            >
              {loading ? t('repository.searching') : t('repository.search')}
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-2 rounded-lg border p-3 md:grid-cols-3">
            <p className="text-sm md:col-span-3">{t('repository.fileNote')}</p>
            <input
              value={uploadPayload.title}
              disabled={uploading || pendingDocument !== null}
              onChange={(event) =>
                setUploadPayload((previous) => ({ ...previous, title: event.target.value }))
              }
              aria-label={t('repository.uploadFields.title')}
              placeholder={t('repository.uploadFields.title')}
              className="rounded border px-3 py-2 text-sm"
            />
            <label className="text-sm">
              {t('repository.uploadFile')}
              <input
                ref={newFileInput}
                type="file"
                aria-label={t('repository.uploadFile')}
                disabled={uploading || pendingDocument !== null}
                onChange={(event) => setUploadFile(event.target.files?.[0] ?? null)}
                className="block w-full rounded border px-3 py-2 text-sm"
              />
            </label>
            <input
              value={uploadPayload.documentType}
              disabled={uploading || pendingDocument !== null}
              onChange={(event) =>
                setUploadPayload((previous) => ({ ...previous, documentType: event.target.value }))
              }
              aria-label={t('repository.uploadFields.documentType')}
              placeholder={t('repository.uploadFields.documentType')}
              className="rounded border px-3 py-2 text-sm"
            />
            <select
              value={uploadPayload.privacyLabel}
              disabled={uploading || pendingDocument !== null}
              onChange={(event) =>
                setUploadPayload((previous) => ({ ...previous, privacyLabel: event.target.value }))
              }
              aria-label={t('repository.privacyLabel')}
              className="rounded border px-3 py-2 text-sm"
              required
            >
              {[
                'public_internal',
                'team_confidential',
                'lro_confidential',
                'privileged',
                'case_restricted',
                'highly_sensitive',
              ].map((value) => (
                <option key={value} value={value}>
                  {t(`repository.privacyLabels.${value}`)}
                </option>
              ))}
            </select>
            <select
              value={uploadPayload.linkedEntityType ?? 'grievance'}
              disabled={uploading || pendingDocument !== null}
              onChange={(event) =>
                setUploadPayload((previous) => ({
                  ...previous,
                  linkedEntityType: event.target.value as 'case' | 'grievance',
                }))
              }
              aria-label={t('repository.uploadFields.linkedEntityType')}
              className="rounded border px-3 py-2 text-sm"
            >
              <option value="grievance">{t('repository.linkKinds.grievance')}</option>
              <option value="case">{t('repository.linkKinds.case')}</option>
            </select>
            <input
              value={uploadPayload.linkedEntityId ?? ''}
              disabled={uploading || pendingDocument !== null}
              onChange={(event) =>
                setUploadPayload((previous) => ({
                  ...previous,
                  linkedEntityId: event.target.value,
                  linkedEntityType: previous.linkedEntityType ?? 'grievance',
                }))
              }
              aria-label={t('repository.uploadFields.linkedEntityId')}
              placeholder={t('repository.uploadFields.linkedEntityId')}
              className="rounded border px-3 py-2 text-sm"
            />
            <Button
              onClick={() => void uploadDocument()}
              disabled={
                uploading ||
                pendingDocument !== null ||
                !organizationId ||
                !uploadFile ||
                !uploadPayload.title ||
                !uploadPayload.privacyLabel
              }
            >
              {uploading ? t('repository.uploading') : t('repository.uploadGoverned')}
            </Button>
            {pendingDocument && (
              <div className="md:col-span-3">
                <p role="status">{t('repository.createPending')}</p>
                <Button
                  variant="outline"
                  disabled={uploading}
                  onClick={() => void uploadDocument(true)}
                >
                  {t('repository.retryCreate')}
                </Button>
              </div>
            )}
            {createError && (
              <p role="alert" className="md:col-span-3">
                {createError}
              </p>
            )}
          </div>

          <div className="rounded-lg border p-3">
            <div className="mb-3 text-sm font-medium">OCR Ingestion</div>
            {organizationId ? (
              <OCRUpload
                organizationId={organizationId}
                maxFiles={5}
                onUploadComplete={() => {
                  void loadRepository()
                }}
              />
            ) : (
              <p className="text-sm text-gray-600">
                Organization context is loading. OCR upload will be available shortly.
              </p>
            )}
          </div>

          <div className="space-y-2">
            {scopedRepoDocs.map((doc) => (
              <div key={String(doc.id)} className="flex flex-wrap items-center gap-2 rounded border px-3 py-2 text-sm">
                <button type="button" onClick={() => void loadDocumentDetails(String(doc.id))} className="font-medium text-left text-blue-700 hover:underline">
                  {String(doc.title ?? doc.name ?? doc.filename ?? doc.id)}
                </button>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">
                  {String(doc.documentType ?? t('repository.defaults.documentType'))}
                </span>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                  {String(doc.privacyLabel ?? t('repository.defaults.privacyLabel'))}
                </span>
                <span className="text-xs text-gray-500">
                  {String(doc.linkedEntityType ?? t('repository.defaults.unlinked'))}:
                  {String(doc.linkedEntityId ?? '-')}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void openAuthorizedDownload(String(doc.id))}
                  className="ml-auto"
                >
                  {copy.download}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={versioning}
                  onClick={() => void appendVersion(String(doc.id))}
                >
                  {t('repository.addVersion')}
                </Button>
              </div>
            ))}
            {scopedRepoDocs.length === 0 && !loading && !notice && (
              <p className="text-sm text-gray-500">{t('repository.empty')}</p>
            )}
          </div>
        </TabsContent>

        <TabsContent value="library">
          <DocumentLibraryBrowser
            items={repositoryItems}
            onUpload={() => setActiveTab('repository')}
            onDownload={handleDownloadDocument}
            onPreview={handlePreviewDocument}
            onSelectionChange={setSelectedLibraryItems}
            selectionResetSignal={selectionResetSignal}
          />
        </TabsContent>

        <TabsContent value="search">
          <DocumentSearchAdvanced
            onSearch={handleSearch}
            suggestions={repositoryItems.slice(0, 5).map((item) => ({
              id: item.id,
              text: item.name,
              type: 'recent' as const,
            }))}
            savedSearches={savedSearches}
            onSaveSearch={handleSaveSearch}
            owners={availableUsers}
            tags={availableTags}
          />
        </TabsContent>

        <TabsContent value="templates">
          <DocumentTemplateManager
            templates={templateItems}
            categories={availableTags.map((tag) => ({ id: tag, name: tag, count: scopedRepoDocs.filter((doc) => doc.documentType === tag || doc.privacyLabel === tag).length }))}
            onUseTemplate={(template) => {
              setUploadPayload((prev) => ({
                ...prev,
                title: template.name,
                filename: template.name,
                documentType: template.category,
              }))
              setActiveTab('repository')
            }}
            onPreviewTemplate={(template) => handleOpenDocument(template.id)}
          />
        </TabsContent>

        <TabsContent value="retention">
          <DocumentRetentionPolicy
            legalHolds={null}
            unavailableNotice={copy.retention_unavailable}
            stats={{
              totalDocuments: scopedRepoDocs.length,
              documentsUnderRetention: null,
              documentsOnHold: null,
              scheduledForArchival: null,
              scheduledForDeletion: null,
            }}
            categories={availableTags}
          />
        </TabsContent>

        <TabsContent value="bulk">
          <DocumentBulkOperations
            selectedCount={selectedLibraryItems.length}
            onClearSelection={handleClearSelection}
            onBulkDownload={handleBulkDownload}
            onBulkShare={handleBulkShare}
            folders={[]}
            availableTags={availableTags}
          />
        </TabsContent>
      </Tabs>

      {/* Document Version Control Modal */}
      {detailLoading && <p role="status" data-testid="document-detail-loading">{browserCopy(locale).loading}</p>}
      {selectedDocumentId && selectedDocument && loadedScope === scope && (
        <DocumentVersionControl
          document={{
            id: selectedDocumentId,
            name:
              selectedDocument?.title ??
              selectedDocument?.name ??
              t('versionControl.defaultDocumentName'),
            currentVersion: selectedDocumentVersions[0]?.versionNumber ?? 1,
            totalVersions: selectedDocumentVersions.length || 1,
          }}
          versions={selectedDocumentVersions}
          canDownload={(version) => version.isCurrent}
          onDownload={() => {
            void openAuthorizedDownload(selectedDocumentId)
          }}
        />
      )}
    </div>
  )
}
