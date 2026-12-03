"use client";

import { CaseDeadlines } from '@/components/claims/case-deadlines';
import { CaseEvidenceExport } from '@/components/claims/case-evidence-export';
import { CaseStatusActions } from './case-status-actions';

import React from 'react';
import Link from 'next/link';
import { caseContinuationLabel,caseMatterPhase,isFormalReferral,verifiedContinuationId } from '@/lib/cases/case-matter-state';
/**
 * Case Queue (LRO Workbench) - Client Component
 * For union representatives to manage and review member cases
 */

import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useUser } from '@nzila/platform-auth/entra/client';
import { useLocale, useTranslations } from 'next-intl';
import { useOrganization } from "@/lib/hooks/use-organization";
import {
  Clipboard,
  Clock,
  AlertCircle,
  CheckCircle,
  XCircle,
  User,
  Calendar,
  Flag,
  Filter,
  Search,
  ArrowUpDown,
  MessageSquare,
  FileText,
  Send,
  Phone,
  Mail,
  ChevronDown,
  UserCheck,
  TrendingUp,
  AlertTriangle,
  Gavel,
  Loader2,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeading } from '@/components/dashboard/page-heading';
import { failureLanguage, readApiFailure, userFailureText } from '@/lib/client/api-envelope';

type CaseStatus = "pending" | "in-review" | "approved" | "rejected" | "resolved" | "continuation-unverified";
type CasePriority = "low" | "medium" | "high" | "urgent";
type SortField = "submittedDate" | "priority" | "status" | "title";
type SortOrder = "asc" | "desc";

// A claim as /api/workbench/assigned sends it: dates are text. A claim the caller holds only in triage (access: 'triage') carries the triage fields alone, so the rest are optional.
// The queue carries no notes: a case's notes are read from the case itself (see loadNotes).
interface DbClaim {
  claimId: string;
  claimNumber: string | null;
  organizationId: string;
  access?: 'case' | 'triage';
  canAssign?: boolean;
  canAddNote?: boolean;
  canTransition?: boolean;
  canClose?: boolean;
  canExportSealedEvidence?: boolean;
  claimType: string;
  status: string;
  resolutionOutcome?: string | null;
  formalGrievanceId?: string | null;
  formalGrievanceStatus?: string | null;
  priority: string;
  isAnonymous?: boolean | null;
  assignedTo?: string | null;
  createdAt: string;
  updatedAt: string;
  memberId?: string | null;
  description?: string | null;
  memberName?: string | null;
  memberEmail?: string | null;
  memberPhone?: string | null;
}

/** What /api/workbench/assigned answers (the framework wraps it as { data }): the queue, and what the caller may do with it. */
interface WorkbenchAnswer {
  data?: { claims?: DbClaim[]; capabilities?: { canAssign?: boolean } };
}

/** The notes of a case as the case's own notes route lists them: its history, newest first, of which the entries of type "note" are the notes. */
interface CaseNotesAnswer {
  notes?: Array<{ updateType?: string | null; message?: string | null }>;
}

type CaseNotes = { status: 'loading' } | { status: 'ready'; notes: string[] } | { status: 'unavailable' };

interface Case {
  id: string;
  claimId: string;
  organizationId: string;
  title: string;
  description: string;
  status: CaseStatus;
  sourceStatus: string;
  continuationLabel: string | null;
  formalGrievanceId: string | null;
  priority: CasePriority;
  category: string;
  submittedDate: string;
  memberId: string;
  memberName: string;
  memberEmail: string;
  memberPhone: string;
  assignedTo: string | null;
  daysOpen: number;
  claimType: string;
  triage: boolean;
  canAssign: boolean;
  canAddNote: boolean;
  canTransition: boolean;
  canClose: boolean;
  canExportSealedEvidence: boolean;
}

// Map database claim types to UI-friendly labels
const claimTypeLabels: Record<string, string> = {
  grievance_discipline: 'discipline', grievance_pay: 'wageHour',
  grievance_schedule: 'scheduling', grievance_benefits: 'benefits', grievance_leave: 'leave',
  discrimination_race: 'discrimination', discrimination_gender: 'discrimination',
  discrimination_age: 'discrimination', discrimination_disability: 'discrimination',
  harassment_sexual: 'harassment', harassment_workplace: 'harassment',
  workplace_safety: 'safety', contract_violation: 'contractViolation',
};

// Map database status to UI status
const mapDbStatusToUi = (dbStatus: string): CaseStatus => {
  const statusMap: Record<string, CaseStatus> = {
    "submitted": "pending",
    "under_review": "in-review",
    "assigned": "in-review",
    "investigation": "in-review",
    "pending_documentation": "in-review",
    "resolved": "resolved",
    "rejected": "rejected",
    "closed": "resolved",
  };
  return statusMap[dbStatus] || "pending";
};

// Map database priority to UI priority
const mapDbPriorityToUi = (dbPriority: string): CasePriority => {
  const priorityMap: Record<string, CasePriority> = {
    "low": "low",
    "medium": "medium",
    "high": "high",
    "critical": "urgent",
  };
  return priorityMap[dbPriority] || "medium";
};

// Calculate days open
const calculateDaysOpen = (createdAt: string): number => {
  const created = new Date(createdAt);
  const now = new Date();
  const diffTime = Math.abs(now.getTime() - created.getTime());
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return diffDays;
};

// Convert database claim to UI case (now with member details from API)
const mapDbClaimToCase = (claim: DbClaim, t: (key: string) => string, locale = 'en'): Case => ({
  // Representative filing and retained records can have no business reference.
  // Use the actual case id so null never collides with the collapsed selection;
  // the nullable business number remains unchanged in storage and the API.
  id: claim.claimNumber || claim.claimId,
  claimId: claim.claimId,
  organizationId: claim.organizationId,
  triage: claim.access === 'triage',
  canAssign: claim.canAssign === true && !isFormalReferral(claim),
  canAddNote: claim.canAddNote === true,
  canTransition: claim.canTransition === true && !isFormalReferral(claim),
  canClose: claim.canClose === true && !isFormalReferral(claim),
  canExportSealedEvidence: claim.canExportSealedEvidence === true,
  sourceStatus: claim.status,
  continuationLabel: claim.access === 'triage' ? null : caseContinuationLabel(claim,locale),
  formalGrievanceId: claim.access === 'triage' ? null : verifiedContinuationId(claim),
  title: claimTypeLabels[claim.claimType] ? t(`workbench.caseTypes.${claimTypeLabels[claim.claimType]}`) : claim.claimType || t('workbench.untitledCase'),
  description: claim.description ?? '',
  status: claim.access !== 'triage' && isFormalReferral(claim) ? (caseMatterPhase(claim) === 'active' ? 'in-review' : caseMatterPhase(claim) === 'resolved' ? 'resolved' : 'continuation-unverified') : mapDbStatusToUi(claim.status),
  priority: mapDbPriorityToUi(claim.priority),
  category: claimTypeLabels[claim.claimType] ? t(`workbench.caseTypes.${claimTypeLabels[claim.claimType]}`) : claim.claimType || t('workbench.generalCase'),
  submittedDate: new Date(claim.createdAt).toISOString(),
  memberId: claim.memberId ?? '',
  memberName: claim.access === 'triage'
    ? t('workbench.restrictedMember')
    : claim.memberName || t(claim.isAnonymous ? 'workbench.anonymousMember' : 'workbench.unknownMember'),
  memberEmail: claim.memberEmail || "",
  memberPhone: claim.memberPhone || "",
  assignedTo: claim.assignedTo || null,
  daysOpen: calculateDaysOpen(claim.createdAt),
  claimType: claim.claimType || '',
});

const statusConfig: Record<CaseStatus, { icon: React.ReactElement; color: string; dotColor: string }> = {
  "continuation-unverified": {icon:<AlertCircle className="w-4 h-4" />,color:"text-gray-700 bg-gray-100 border-gray-200",dotColor:"bg-gray-500"},
  pending: { 
    icon: <Clock className="w-4 h-4" />, 
    color: "text-yellow-700 bg-yellow-100 border-yellow-200",
    dotColor: "bg-yellow-500"
  },
  "in-review": { 
    icon: <AlertCircle className="w-4 h-4" />, 
    color: "text-blue-700 bg-blue-100 border-blue-200",
    dotColor: "bg-blue-500"
  },
  approved: { 
    icon: <CheckCircle className="w-4 h-4" />, 
    color: "text-green-700 bg-green-100 border-green-200",
    dotColor: "bg-green-500"
  },
  rejected: { 
    icon: <XCircle className="w-4 h-4" />, 
    color: "text-red-700 bg-red-100 border-red-200",
    dotColor: "bg-red-500"
  },
  resolved: { 
    icon: <CheckCircle className="w-4 h-4" />, 
    color: "text-gray-700 bg-gray-100 border-gray-200",
    dotColor: "bg-gray-500"
  }
};

/** The notes of one open case: read from the case when its details open, so while they load or when they cannot be read the panel says so, and a case with no notes shows nothing. */
function CaseNotesPanel({ state }: { state: CaseNotes | undefined }) {
  const t = useTranslations();
  if (!state || state.status === 'loading') {
    return <p role="status" className="mb-6 text-sm text-gray-600">{t('workbench.caseNotesLoading')}</p>;
  }
  if (state.status === 'unavailable') {
    return <p role="alert" className="mb-6 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{t('workbench.caseNotesUnavailable')}</p>;
  }
  if (state.notes.length === 0) return null;
  return (
    <div className="mb-6">
      <h4 className="text-sm font-semibold text-gray-900 mb-3 flex items-center gap-2">
        <MessageSquare className="w-4 h-4" />
        {t('workbench.caseNotes', { count: state.notes.length })}
      </h4>
      <div className="space-y-2">
        {state.notes.map((note, idx) => (
          <div key={idx} className="bg-green-50 p-3 rounded-lg text-sm text-gray-700">
            <div className="flex items-start gap-2">
              <FileText className="w-4 h-4 text-green-600 mt-0.5 shrink-0" />
              <p>{note}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function WorkbenchConsole({ showGrievanceCases = false }: { showGrievanceCases?: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const loadingErrorMessage = t('workbench.errorLoadingCases');
  const { user } = useUser();
  const { organizationId, organization } = useOrganization();
  const isPlatformOrg = organization?.type === 'platform';
  const [cases, setCases] = useState<Case[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedStatus, setSelectedStatus] = useState<CaseStatus | "all">("all");
  const [selectedPriority, setSelectedPriority] = useState<CasePriority | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedCase, setExpandedCase] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>("submittedDate");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");
  const [newNote, setNewNote] = useState<Record<string, string>>({});
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [escalatingId, setEscalatingId] = useState<string | null>(null);
  const [canAssign, setCanAssign] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [caseNotes, setCaseNotes] = useState<Record<string, CaseNotes>>({});
  const [statusActionRevision, setStatusActionRevision] = useState(0);

  const priorityConfig: Record<CasePriority, { label: string; color: string; icon: React.ReactElement }> = {
    low: { label: t('workbench.priorities.low'), color: "text-gray-800 bg-gray-100", icon: <Flag className="w-3 h-3" /> },
    medium: { label: t('workbench.priorities.medium'), color: "text-blue-800 bg-blue-100", icon: <Flag className="w-3 h-3" /> },
    high: { label: t('workbench.priorities.high'), color: "text-orange-800 bg-orange-100", icon: <Flag className="w-3 h-3" /> },
    urgent: { label: t('workbench.priorities.urgent'), color: "text-red-800 bg-red-100", icon: <AlertTriangle className="w-3 h-3" /> }
  };

  // Fetch assigned claims from database
  useEffect(() => {
    const fetchAssignedClaims = async () => {
      try {
        setIsLoading(true);
        setError(null);

        // Platform admins see all cases across all orgs;
        // regular users see only their organization's cases
        const url = organizationId && !isPlatformOrg
          ? `/api/workbench/assigned?organizationId=${organizationId}`
          : '/api/workbench/assigned';
        const response = await fetch(url);
        
        if (!response.ok) {
          throw await readApiFailure(response);
        }

        const answer = (await response.json()) as WorkbenchAnswer;
        const claims = answer.data?.claims;
        if (!Array.isArray(claims)) throw new Error(loadingErrorMessage);
        setCanAssign(answer.data?.capabilities?.canAssign === true);
        const mappedCases = claims.map(claim => mapDbClaimToCase(claim, t, locale));
        setCases(mappedCases);
      } catch (err) {
        setError(userFailureText(err, loadingErrorMessage, failureLanguage(locale)));
      } finally {
        setIsLoading(false);
      }
    };

    fetchAssignedClaims();
  }, [organizationId, isPlatformOrg, loadingErrorMessage, t, locale]);

  // Filter and sort cases
  const filteredAndSortedCases = cases
    .filter(c => {
      const matchesStatus = selectedStatus === "all" || c.status === selectedStatus;
      const matchesPriority = selectedPriority === "all" || c.priority === selectedPriority;
      const q = searchQuery.toLowerCase();
      const matchesSearch = 
        (c.title ?? "").toLowerCase().includes(q) ||
        (c.memberName ?? "").toLowerCase().includes(q) ||
        (c.id ?? "").toLowerCase().includes(q) ||
        (c.category ?? "").toLowerCase().includes(q);
      
      return matchesStatus && matchesPriority && matchesSearch;
    })
    .sort((a, b) => {
      let comparison = 0;
      
      switch (sortField) {
        case "submittedDate":
          comparison = new Date(a.submittedDate).getTime() - new Date(b.submittedDate).getTime();
          break;
        case "priority":
          const priorityOrder = { urgent: 4, high: 3, medium: 2, low: 1 };
          comparison = priorityOrder[a.priority] - priorityOrder[b.priority];
          break;
        case "status":
          comparison = a.status.localeCompare(b.status);
          break;
        case "title":
          comparison = a.title.localeCompare(b.title);
          break;
      }
      
      return sortOrder === "asc" ? comparison : -comparison;
    });

  // Calculate stats
  const pendingCount = cases.filter(c => c.status === "pending").length;
  const inReviewCount = cases.filter(c => c.status === "in-review").length;
  const urgentCount = cases.filter(c => c.priority === "urgent").length;
  const avgDaysOpen = cases.length > 0 ? Math.round(cases.reduce((sum, c) => sum + c.daysOpen, 0) / cases.length) : 0;

  // Refetch cases after mutation
  const refetchCases = async () => {
    const url = organizationId && !isPlatformOrg
      ? `/api/workbench/assigned?organizationId=${organizationId}`
      : '/api/workbench/assigned';
    const response = await fetch(url);
    if (response.ok) {
      const answer = (await response.json()) as WorkbenchAnswer;
      const claims = answer.data?.claims;
      if (!Array.isArray(claims)) {
        setError(t('workbench.errorLoadingCases'));
        return;
      }
      setCases(claims.map(claim => mapDbClaimToCase(claim, t, locale)));
    }
  };

  // The queue does not carry a case's notes: they are read from the case when its details are opened, and again after a note is added.
  const loadNotes = async (claimId: string) => {
    setCaseNotes(current => ({ ...current, [claimId]: { status: 'loading' } }));
    try {
      const res = await fetch(`/api/cases/${claimId}/notes`);
      if (!res.ok) throw new Error(`Failed to fetch case notes: ${res.statusText}`);
      const answer = (await res.json()) as CaseNotesAnswer;
      if (!Array.isArray(answer.notes)) throw new Error('Unexpected case notes response');
      // The route lists the case's history newest first; the notes are shown oldest first, as they were written.
      const notes = answer.notes
        .filter((entry): entry is { updateType: 'note'; message: string } => entry.updateType === 'note' && typeof entry.message === 'string')
        .map(entry => entry.message)
        .reverse();
      setCaseNotes(current => ({ ...current, [claimId]: { status: 'ready', notes } }));
    } catch {
      setCaseNotes(current => ({ ...current, [claimId]: { status: 'unavailable' } }));
    }
  };

  const toggleCase = (caseItem: Case, isExpanded: boolean) => {
    setExpandedCase(isExpanded ? null : caseItem.id);
    if (!isExpanded && !caseItem.triage) void loadNotes(caseItem.claimId);
  };

  const handleAutomaticAssignment = async (caseItem: Case) => {
    setActionLoading(caseItem.id);
    try {
      const res = await fetch(`/api/cases/${caseItem.claimId}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ automatic: true }),
      });
      if (res.ok) {
        setActionError(null);
        await refetchCases();
      } else {
        setActionError(res.status === 409
          ? (locale.startsWith('fr') ? 'Aucune attribution effectuée. Vérifiez l’attribution actuelle, l’expertise et la capacité des représentants.' : 'No assignment made. Check the current assignment and representatives’ expertise and capacity.')
          : t('workbench.assignDenied'));
        await refetchCases();
      }
    } catch {
      setActionError(t('workbench.actionFailed'));
      await refetchCases();
    } finally {
      setActionLoading(null);
    }
  };

  const handleAddNote = async (caseItem: Case) => {
    const note = newNote[caseItem.id];
    if (!note || !note.trim()) return;
    setActionLoading(caseItem.id);
    try {
      const res = await fetch(`/api/cases/${caseItem.claimId}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: note }),
      });
      if (res.ok) {
        setActionError(null);
        setNewNote({ ...newNote, [caseItem.id]: '' });
        await loadNotes(caseItem.claimId);
      } else {
        setActionError(t('workbench.actionFailed'));
      }
    } catch {
      setActionError(t('workbench.actionFailed'));
    } finally {
      setActionLoading(null);
    }
  };

  const handleUpdateStatus = async (caseItem: Case, targetStatus: string) => {
    setActionLoading(caseItem.id);
    try {
      const res = await fetch(`/api/cases/${caseItem.claimId}/transition`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetStatus }),
      });
      if (res.ok) {
        setActionError(null);
      } else {
        setActionError(t('workbench.actionFailed'));
      }
    } catch {
      setActionError(t('workbench.actionFailed'));
    } finally {
      // A lost response may have committed. Refresh reads; never replay the write.
      await refetchCases();
      setActionLoading(null);
      setStatusActionRevision(value => value + 1);
    }
  };

  const handleEscalateToGrievance = async (caseItem: Case) => {
    setEscalatingId(caseItem.id);
    try {
      const res = await fetch(`/api/cases/${caseItem.claimId}/escalate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: locale.startsWith('fr') ? 'Escaladé depuis la file des dossiers' : 'Escalated from case queue' }),
      });
      if (res.ok) {
        setActionError(null);
        await refetchCases();
      } else {
        setActionError(t('workbench.actionFailed'));
      }
    } catch {
      setActionError(t('workbench.actionFailed'));
    } finally {
      setEscalatingId(null);
    }
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder(sortOrder === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortOrder("desc");
    }
  };

  return (
    <div className="min-w-0">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="min-w-0 space-y-6"
      >
        {/* Header */}
        <PageHeading title={t('workbench.title')} description={t('workbench.subtitle')} />
        <div className="flex flex-wrap gap-4">
          <a className="inline-flex min-h-11 items-center text-sm underline" href={`/${locale}/dashboard/workbench/workaid`}>{t('workAidPage.openJourney')}</a>
          {showGrievanceCases && <a className="inline-flex min-h-11 items-center text-sm underline" href={`/${locale}/dashboard/grievances`}>{t('workbench.grievanceCases')}</a>}
        </div>

        {/* Loading State */}
        {isLoading && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex justify-center items-center py-20"
          >
            <div className="text-center">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto mb-4"></div>
              <p className="text-gray-600">{t('workbench.loadingCases')}</p>
            </div>
          </motion.div>
        )}

        {/* Error State */}
        {error && (
          <motion.div
            role="alert"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-red-50 border border-red-200 rounded-lg p-6 mb-6"
          >
            <div className="flex items-center gap-3">
              <XCircle className="text-red-600" size={24} />
              <div>
                <h3 className="font-semibold text-red-900">{t('workbench.errorLoadingCases')}</h3>
                <p className="text-red-700">{error}</p>
              </div>
            </div>
          </motion.div>
        )}

        {actionError && (
          <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 text-red-700">{actionError}</p>
        )}

        {/* Empty State */}
        {!isLoading && !error && cases.length === 0 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-center py-20"
          >
            <Clipboard size={64} className="mx-auto text-gray-400 mb-4" />
            <h3 className="text-xl font-semibold text-gray-700 mb-2">{isPlatformOrg ? t('workbench.empty.noCasesFiledTitle') : t('workbench.empty.noCasesAssignedTitle')}</h3>
            <p className="text-gray-600 mb-6">{isPlatformOrg ? t('workbench.empty.noCasesFiledBody') : t('workbench.empty.noCasesAssignedBody')}</p>
            <p className="text-sm text-gray-500">{isPlatformOrg ? t('workbench.empty.platformHint') : t('workbench.empty.assignedHint')}</p>
          </motion.div>
        )}

        {/* Content - only show when not loading and no error and has cases */}
        {!isLoading && !error && cases.length > 0 && (
          <>
        {/* Stats Cards */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
          >
            <Card className="bg-card border-border shadow-sm hover:shadow-xl transition-shadow">
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-600 mb-1">{t('workbench.pendingAssignment')}</p>
                    <p className="text-3xl font-bold text-yellow-600">{pendingCount}</p>
                  </div>
                  <div className="w-12 h-12 bg-yellow-100 rounded-lg flex items-center justify-center">
                    <Clock className="w-6 h-6 text-yellow-600" />
                  </div>
                </div>
              </CardContent>
            </Card>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
          >
            <Card className="bg-card border-border shadow-sm hover:shadow-xl transition-shadow">
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-600 mb-1">{t('workbench.underReview')}</p>
                    <p className="text-3xl font-bold text-blue-600">{inReviewCount}</p>
                  </div>
                  <div className="w-12 h-12 bg-blue-100 rounded-lg flex items-center justify-center">
                    <AlertCircle className="w-6 h-6 text-blue-600" />
                  </div>
                </div>
              </CardContent>
            </Card>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.3 }}
          >
            <Card className="bg-card border-border shadow-sm hover:shadow-xl transition-shadow">
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-600 mb-1">{t('workbench.urgentCases')}</p>
                    <p className="text-3xl font-bold text-red-600">{urgentCount}</p>
                  </div>
                  <div className="w-12 h-12 bg-red-100 rounded-lg flex items-center justify-center">
                    <AlertTriangle className="w-6 h-6 text-red-600" />
                  </div>
                </div>
              </CardContent>
            </Card>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.4 }}
          >
            <Card className="bg-card border-border shadow-sm hover:shadow-xl transition-shadow">
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-600 mb-1">{t('workbench.avgDaysOpen')}</p>
                    <p className="text-3xl font-bold text-foreground">{avgDaysOpen}</p>
                  </div>
                  <div className="w-12 h-12 bg-muted rounded-lg flex items-center justify-center">
                    <TrendingUp className="w-6 h-6 text-primary" />
                  </div>
                </div>
              </CardContent>
            </Card>
          </motion.div>
        </div>

        {/* Filters and Search */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.5 }}
        >
          <Card className="bg-card border-border shadow-sm mb-8">
            <CardContent className="p-6">
              {/* Search Bar */}
              <div className="relative mb-6">
                <Search className="absolute left-4 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                <input
                  type="text"
                  placeholder={t('workbench.searchPlaceholder')}
                  aria-label={t('workbench.searchPlaceholder')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-12 pr-4 py-3 border border-gray-200 rounded-lg focus:ring-2 focus:ring-ring focus:border-transparent"
                />
              </div>

              {/* Filters */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Status Filter */}
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-2 flex items-center">
                    <Filter className="w-4 h-4 mr-2" />
                    {t('workbench.status')}
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => setSelectedStatus("all")}
                      aria-pressed={selectedStatus === 'all'}
                      className={`min-h-11 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                        selectedStatus === "all"
                          ? "bg-primary text-primary-foreground shadow-md"
                          : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                      }`}
                    >
                      {t('workbench.all')} ({cases.length})
                    </button>
                    <button
                      onClick={() => setSelectedStatus("pending")}
                      aria-pressed={selectedStatus === 'pending'}
                      className={`min-h-11 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                        selectedStatus === "pending"
                          ? "bg-primary text-primary-foreground shadow-md"
                          : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                      }`}
                    >
                      {t('workbench.pending')} ({pendingCount})
                    </button>
                    <button
                      onClick={() => setSelectedStatus("in-review")}
                      aria-pressed={selectedStatus === 'in-review'}
                      className={`min-h-11 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                        selectedStatus === "in-review"
                          ? "bg-primary text-primary-foreground shadow-md"
                          : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                      }`}
                    >
                      {t('workbench.inReview')} ({inReviewCount})
                    </button>
                  </div>
                </div>

                {/* Priority Filter */}
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-2 flex items-center">
                    <Flag className="w-4 h-4 mr-2" />
                    {t('workbench.priority')}
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => setSelectedPriority("all")}
                      aria-pressed={selectedPriority === 'all'}
                      className={`min-h-11 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                        selectedPriority === "all"
                          ? "bg-primary text-primary-foreground shadow-md"
                          : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                      }`}
                    >
                      {t('workbench.all')}
                    </button>
                    {(["urgent", "high", "medium", "low"] as CasePriority[]).map(priority => {
                      const count = cases.filter(c => c.priority === priority).length;
                      return (
                        <button
                          key={priority}
                          onClick={() => setSelectedPriority(priority)}
                          aria-pressed={selectedPriority === priority}
                          className={`min-h-11 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                            selectedPriority === priority
                              ? "bg-primary text-primary-foreground shadow-md"
                              : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                          }`}
                        >
                          {priorityConfig[priority].label} ({count})
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Sort Controls */}
              <div className="mt-6 pt-6 border-t border-gray-200">
                <label className="text-sm font-medium text-gray-700 mb-2 flex items-center">
                  <ArrowUpDown className="w-4 h-4 mr-2" />
                  {t('workbench.sortBy')}
                </label>
                <div className="flex flex-wrap gap-2">
                  {[
                    { field: "submittedDate" as SortField, key: "submittedDate" },
                    { field: "priority" as SortField, key: "priority" },
                    { field: "status" as SortField, key: "status" },
                    { field: "title" as SortField, key: "title" }
                  ].map(({ field, key }) => (
                    <button
                      key={field}
                      onClick={() => handleSort(field)}
                      aria-pressed={sortField === field}
                      className={`min-h-11 px-4 py-2 rounded-lg text-sm font-medium transition-all flex items-center gap-2 ${
                        sortField === field
                          ? "bg-primary text-primary-foreground shadow-md"
                          : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                      }`}
                    >
                      {t(`workbench.sortFields.${key}`)}
                      {sortField === field && (
                        <span className="text-xs">
                          {sortOrder === "asc" ? "\u2191" : "\u2193"}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>
        </motion.div>

        {/* Cases List */}
        <div className="space-y-6">
          <AnimatePresence>
            {filteredAndSortedCases.length === 0 ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                <Card className="bg-card border-border shadow-sm">
                  <CardContent className="p-12 text-center">
                    <Clipboard className="w-16 h-16 text-gray-400 mx-auto mb-4" />
                    <h3 className="text-xl font-semibold text-gray-900 mb-2">
                      {t('workbench.noCasesFound')}
                    </h3>
                    <p className="text-gray-600 mb-6">
                      {searchQuery || selectedStatus !== "all" || selectedPriority !== "all"
                        ? t('workbench.adjustFilters')
                        : t('workbench.allProcessed')}
                    </p>
                    {(searchQuery || selectedStatus !== "all" || selectedPriority !== "all") && (
                      <button
                        onClick={() => {
                          setSearchQuery("");
                          setSelectedStatus("all");
                          setSelectedPriority("all");
                        }}
                        className="px-6 py-3 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors"
                      >
                        {t('workbench.clearFilters')}
                      </button>
                    )}
                  </CardContent>
                </Card>
              </motion.div>
            ) : (
              filteredAndSortedCases.map((caseItem, index) => {
                const isExpanded = expandedCase === caseItem.id;
                const statusInfo = statusConfig[caseItem.status];
                const priorityInfo = priorityConfig[caseItem.priority];

                return (
                  <motion.div
                    key={caseItem.id}
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -20 }}
                    transition={{ delay: index * 0.05 }}
                  >
                    <Card>
                      <CardContent className="p-6">
                        {/* Case Header */}
                        <div>
                          <div className="flex items-start justify-between mb-4">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-3 mb-3">
                                <span className="text-sm font-mono text-gray-500">
                                  {caseItem.id}
                                </span>
                                <span className={`px-3 py-1 rounded-full text-xs font-medium border flex items-center gap-1 ${statusInfo.color}`}>
                                  <span className={`w-2 h-2 rounded-full ${statusInfo.dotColor} ${caseItem.status === "pending" ? "animate-pulse" : ""}`}></span>
                                  {caseItem.continuationLabel ?? t(`workbench.statuses.${caseItem.status}`)}
                                </span>
                                <span className={`px-2 py-1 rounded-lg text-xs font-medium flex items-center gap-1 ${priorityInfo.color}`}>
                                  {priorityInfo.icon}
                                  {priorityInfo.label}
                                </span>
                                <span className="px-3 py-1 bg-purple-100 text-purple-700 rounded-full text-xs font-medium">
                                  {caseItem.category}
                                </span>
                                {caseItem.daysOpen > 5 && (
                                  <span className="px-2 py-1 bg-red-100 text-red-700 rounded-full text-xs font-medium flex items-center gap-1">
                                    <Clock className="w-3 h-3" />
                                    {t('workbench.daysOpen', { days: caseItem.daysOpen })}
                                  </span>
                                )}
                              </div>
                              <h3 className="text-xl font-bold text-gray-900 mb-2">
                                {caseItem.title}
                              </h3>
                              <p className="text-gray-600 mb-3">
                                {caseItem.description}
                              </p>
                              <div className="flex flex-wrap items-center gap-4 text-sm">
                                <div className="flex items-center gap-2 text-gray-700">
                                  <User className="w-4 h-4" />
                                  <span className="font-medium">{caseItem.memberName}</span>
                                </div>
                                <div className="flex items-center gap-1 text-gray-500">
                                  <Calendar className="w-4 h-4" />
                                  {t('workbench.submittedOn', { date: new Date(caseItem.submittedDate).toLocaleDateString(locale) })}
                                </div>
                                {caseItem.assignedTo && (
                                  <div className="flex items-center gap-1 text-blue-600">
                                    <UserCheck className="w-4 h-4" />
                                    {t('workbench.assignedTo', { name: caseItem.assignedTo })}
                                  </div>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="ml-3 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-input text-primary hover:bg-accent"
                              aria-label={`${isExpanded ? t('workbench.collapse') : t('workbench.expand')} ${caseItem.id}`}
                              aria-expanded={isExpanded}
                              aria-controls={isExpanded ? `case-details-${encodeURIComponent(caseItem.claimId)}` : undefined}
                              onClick={() => toggleCase(caseItem, isExpanded)}
                            >
                              <motion.div
                                animate={{ rotate: isExpanded ? 180 : 0 }}
                                transition={{ duration: 0.3 }}
                              >
                                <ChevronDown className="w-6 h-6" />
                              </motion.div>
                            </button>
                          </div>
                        </div>

                        {/* Expanded Details */}
                        <AnimatePresence>
                          {isExpanded && (
                            <motion.div
                              id={`case-details-${encodeURIComponent(caseItem.claimId)}`}
                              initial={{ opacity: 0, height: 0 }}
                              animate={{ opacity: 1, height: "auto" }}
                              exit={{ opacity: 0, height: 0 }}
                              transition={{ duration: 0.3 }}
                              className="border-t border-gray-200 pt-6 mt-4"
                            >
                              {caseItem.triage ? (
                                <div className="space-y-3">
                                  <p role="note" className="rounded-lg bg-gray-50 p-4 text-sm text-gray-700">
                                    {t('workbench.restrictedMatterNotice')}
                                  </p>
                                  {canAssign && caseItem.canAssign && !caseItem.assignedTo && (
                                    <button onClick={() => handleAutomaticAssignment(caseItem)} disabled={actionLoading === caseItem.id} className="rounded-lg border px-4 py-3 disabled:opacity-50">
                                      {locale.startsWith('fr') ? 'Attribuer selon l’expertise et la charge' : 'Match expertise and assign'}
                                    </button>
                                  )}
                                </div>
                              ) : (<>
                              {/* Member Contact Info */}
                              <div className="bg-blue-50 p-4 rounded-lg mb-6">
                                <h4 className="text-sm font-semibold text-gray-900 mb-3 flex items-center gap-2">
                                  <User className="w-4 h-4" />
                                  {t('workbench.memberContact')}
                                </h4>
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
                                  <div className="flex items-center gap-2 text-gray-700">
                                    <User className="w-4 h-4" />
                                    <span>{caseItem.memberName}</span>
                                  </div>
                                  {caseItem.memberEmail && <div className="min-w-0 flex items-center gap-2 text-gray-700">
                                    <Mail className="w-4 h-4" />
                                    <a href={`mailto:${caseItem.memberEmail}`} className="inline-flex min-h-11 min-w-0 items-center break-all text-primary hover:underline">
                                      {caseItem.memberEmail}
                                    </a>
                                  </div>}
                                  {caseItem.memberPhone && <div className="min-w-0 flex items-center gap-2 text-gray-700">
                                    <Phone className="w-4 h-4" />
                                    <a href={`tel:${caseItem.memberPhone}`} className="inline-flex min-h-11 min-w-0 items-center break-all text-primary hover:underline">
                                      {caseItem.memberPhone}
                                    </a>
                                  </div>}
                                </div>
                              </div>

                              {/* Case Notes */}
                              <CaseNotesPanel state={caseNotes[caseItem.claimId]} />
                              <div className="mb-6"><CaseDeadlines caseId={caseItem.claimId} /></div>
                              {organizationId && user?.id && caseItem.organizationId === organizationId &&
                                <CaseEvidenceExport key={`${organizationId}:${user.id}:${caseItem.claimId}`}
                                  caseId={caseItem.claimId} organizationId={organizationId} actorId={user.id}
                                  allowed={caseItem.canExportSealedEvidence} />}

                              {/* Add Note */}
                              {caseItem.canAddNote && <div className="mb-6">
                                <h4 className="text-sm font-semibold text-gray-900 mb-3 flex items-center gap-2">
                                  <MessageSquare className="w-4 h-4" />
                                  {t('workbench.addCaseNote')}
                                </h4>
                                <div className="flex flex-wrap gap-2">
                                  <input
                                    type="text"
                                    placeholder={t('workbench.addNotePlaceholder')}
                                    aria-label={t('workbench.addNotePlaceholder')}
                                    value={newNote[caseItem.id] || ""}
                                    onChange={(e) => setNewNote({ ...newNote, [caseItem.id]: e.target.value })}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        handleAddNote(caseItem);
                                      }
                                    }}
                                    className="min-h-11 min-w-0 basis-48 flex-1 px-4 py-2 border border-input rounded-lg focus:ring-2 focus:ring-ring focus:border-transparent"
                                  />
                                  <button
                                    onClick={() => handleAddNote(caseItem)}
                                    disabled={!newNote[caseItem.id]?.trim() || actionLoading === caseItem.id}
                                    className="min-h-11 px-6 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                                  >
                                    {actionLoading === caseItem.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                                    {t('workbench.addNote')}
                                  </button>
                                </div>
                              </div>}

                              {/* Action Buttons */}
                              <div className="flex flex-wrap gap-3">
                                {canAssign && caseItem.canAssign && !caseItem.assignedTo && caseItem.memberId !== user?.id && (
                                  <button onClick={() => handleAutomaticAssignment(caseItem)} disabled={actionLoading === caseItem.id} className="rounded-lg border px-4 py-3 disabled:opacity-50">
                                    {locale.startsWith('fr') ? 'Attribuer selon l’expertise et la charge' : 'Match expertise and assign'}
                                  </button>
                                )}
                                {!caseItem.triage && caseItem.canTransition && <CaseStatusActions
                                  caseId={caseItem.claimId}
                                  sourceStatus={caseItem.sourceStatus}
                                  canClose={caseItem.canClose}
                                  disabled={actionLoading === caseItem.id}
                                  revision={statusActionRevision}
                                  onTransition={target => void handleUpdateStatus(caseItem, target)}
                                />}
                                {!caseItem.triage && caseItem.formalGrievanceId && <Link className="rounded-lg border px-4 py-3 underline" href={`/${locale}/dashboard/grievances/${encodeURIComponent(caseItem.formalGrievanceId)}`}>{locale.startsWith('fr') ? 'Ouvrir le grief formel' : 'Open formal grievance'}</Link>}
                                {/* Escalate to formal grievance — only for active grievance-type claims */}
                                {caseItem.canTransition && caseItem.status !== "resolved" && caseItem.status !== "rejected" && (
                                  <button
                                    onClick={() => handleEscalateToGrievance(caseItem)}
                                    disabled={escalatingId === caseItem.id}
                                    className="flex items-center gap-2 px-6 py-3 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
                                  >
                                    {escalatingId === caseItem.id ? <Loader2 className="w-5 h-5 animate-spin" /> : <Gavel className="w-5 h-5" />}
                                    {t('workbench.escalateToGrievance')}
                                  </button>
                                )}
                              </div>
                              </>)}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </CardContent>
                    </Card>
                  </motion.div>
                );
              })
            )}
          </AnimatePresence>
        </div>

        {/* Help Section */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.6 }}
          className="mt-8"
        >
          <Card>
            <CardContent className="p-6">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 bg-primary rounded-lg flex items-center justify-center shrink-0">
                  <Clipboard className="w-6 h-6 text-white" />
                </div>
                <div className="flex-1">
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">
                    {t('workbench.lroBestPractices')}
                  </h3>
                  <ul className="text-gray-600 space-y-1 text-sm mb-4">
                    <li>&bull; {t('workbench.lroTips.review')}</li>
                    <li>&bull; {t('workbench.lroTips.notes')}</li>
                    <li>&bull; {t('workbench.lroTips.prioritize')}</li>
                    <li>&bull; {t('workbench.lroTips.contact')}</li>
                    <li>&bull; {t('workbench.lroTips.coordinate')}</li>
                  </ul>
                </div>
              </div>
            </CardContent>
          </Card>
        </motion.div>
        </>
        )}
      </motion.div>
    </div>
  );
}
