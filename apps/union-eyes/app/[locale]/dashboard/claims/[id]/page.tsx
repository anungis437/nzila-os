'use client';


export const dynamic = 'force-dynamic';
import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { motion } from 'framer-motion';
import { ArrowLeft, Calendar, MapPin, FileText, Clock, AlertCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FileUpload } from '@/components/file-upload';
import { Button } from '@/components/ui/button';
import { CaseIncidentPanel } from '@/components/health-safety/CaseIncidentPanel';
import { CaseProcedureConsole } from '@/components/procedure/case-procedure-console';
import { useOrganizationId } from '@/lib/hooks/use-organization';
import {useCanonicalActorScope,useWorkspaceFetch} from '@/lib/hooks/use-canonical-actor-scope';
import { CaseDeadlines } from '@/components/claims/case-deadlines';
import { usePilotTracking } from '@/lib/hooks/use-pilot-tracking';
import { envelopeRow, envelopeRows, readApiError } from '@/lib/client/api-envelope';
import { formatDay } from '@/lib/client/day';
import type { ClaimAttachmentWire as ClaimAttachment, ClaimDetailWire } from '@/lib/cases/claim-detail-wire';
import Link from 'next/link';

interface CaseActivity {
  id: string;
  timestamp: string | null;
  description: string | null;
}

// What GET /api/claims/{id} answers with and this page reads: the declaration the route and the test of its query share (a column the schema leaves nullable is null when nothing was recorded).
type Claim = Pick<
  ClaimDetailWire,
  | 'claimId'
  | 'claimNumber'
  | 'claimType'
  | 'status'
  | 'formalGrievanceId'
  | 'resolutionOutcome'
  | 'priority'
  | 'incidentDate'
  | 'location'
  | 'description'
  | 'desiredOutcome'
  | 'attachments'
  | 'witnessesPresent'
  | 'witnessDetails'
  | 'createdAt'
  | 'updatedAt'
>;

export default function ClaimDetailPage() {
  const organizationId=useOrganizationId(),params=useParams(),scope=useCanonicalActorScope(organizationId);
  if(!scope.actorId)return null;
  return <ClaimDetailWorkspace key={`${scope.key}:${String(params.id)}`}/>;
}
function ClaimDetailWorkspace() {
  const {request:scopedFetch,assertCurrent}=useWorkspaceFetch();
  const t = useTranslations();
  const locale = useLocale();
  const organizationId = useOrganizationId();

  // A column the schema leaves nullable is blank when nothing was recorded: say so, rather than print an empty value or "Invalid Date".
  const recorded = (value: string | null) => (value?.trim() ? value : t('claims.notRecorded'));
  const instantDay = (value: string | null) => {
    const instant = value ? new Date(value) : null;
    return instant && !Number.isNaN(instant.getTime()) ? instant.toLocaleDateString(locale) : '—';
  };

  const statusLabels: Record<string, { label: string; color: string }> = {
    submitted: { label: t('claimStatus.submitted'), color: 'bg-blue-100 text-blue-800' },
    under_review: { label: t('claimStatus.underReview'), color: 'bg-yellow-100 text-yellow-800' },
    assigned: { label: t('claimStatus.assigned'), color: 'bg-purple-100 text-purple-800' },
    investigation: { label: t('claimStatus.investigation'), color: 'bg-orange-100 text-orange-800' },
    pending_documentation: { label: t('claimStatus.pendingDocs'), color: 'bg-amber-100 text-amber-800' },
    resolved: { label: t('status.resolved'), color: 'bg-green-100 text-green-800' },
    rejected: { label: t('status.rejected'), color: 'bg-red-100 text-red-800' },
    closed: { label: t('claimStatus.closed'), color: 'bg-gray-100 text-gray-800' },
  };

  const priorityLabels: Record<string, { label: string; color: string }> = {
    low: { label: t('priority.low'), color: 'bg-gray-100 text-gray-700' },
    medium: { label: t('priority.medium'), color: 'bg-blue-100 text-blue-700' },
    high: { label: t('priority.high'), color: 'bg-orange-100 text-orange-700' },
    critical: { label: t('priority.urgent'), color: 'bg-red-100 text-red-700' },
  };

  const claimTypeLabels: Record<string, string> = {
    grievance_discipline: t('claimTypes.grievanceDiscipline'),
    grievance_schedule: t('claimTypes.grievanceSchedule'),
    grievance_pay: t('claimTypes.grievancePay'),
    workplace_safety: t('claimTypes.workplaceSafety'),
    discrimination_age: t('claimTypes.discriminationAge'),
    discrimination_gender: t('claimTypes.discriminationGender'),
    discrimination_race: t('claimTypes.discriminationRace'),
    discrimination_disability: t('claimTypes.discriminationDisability'),
    harassment_verbal: t('claimTypes.harassmentVerbal'),
    harassment_physical: t('claimTypes.harassmentPhysical'),
    harassment_sexual: t('claimTypes.harassmentSexual'),
    contract_dispute: t('claimTypes.contractDispute'),
    retaliation: t('claimTypes.retaliation'),
    other: t('claimTypes.other'),
  };
  const params = useParams();
  const _router = useRouter();
  const claimId = params.id as string;
  const { trackCaseViewed } = usePilotTracking();
  
  const [claim, setClaim] = useState<Claim | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [activity, setActivity] = useState<CaseActivity[]>([]);
  const [activityFailed, setActivityFailed] = useState(false);

  useEffect(() => {
    const fetchClaim = async () => {
      try {
        setLoading(true);
        const response = await scopedFetch(`/api/claims/${claimId}`);

        // A missing case and one the user may not read are intentionally indistinguishable.
        if (response.status === 404 || response.status === 403) {
          setUnavailable(true);
          return;
        }
        
        if (!response.ok) {
          throw new Error(await readApiError(response, `HTTP ${response.status} ${response.statusText}`));
        }
        
        // The route answers { success, data: { data: <the case> } }: the framework's envelope around the route's own { data }.
        const claimData = envelopeRow(await response.json()) as unknown as Claim;
        assertCurrent();
        setClaim(claimData);
        trackCaseViewed(claimData.claimId ?? claimId);
        
        // Member-visible case activity from the canonical timeline (visibility-scoped server side)
        try {
          const timelineResponse = await scopedFetch(`/api/cases/${claimData.claimId ?? claimId}/timeline`);
          if (!timelineResponse.ok) throw new Error(`HTTP ${timelineResponse.status}`);
          setActivity(envelopeRows(await timelineResponse.json()) as CaseActivity[]);
        } catch {
          // The case itself loaded; only its activity did not, and the card says so rather than reading as "no activity".
          setActivityFailed(true);
        }
      } catch (err) {
setError(err instanceof Error ? err.message : 'Failed to load claim');
      } finally {
        setLoading(false);
      }
    };

    if (claimId) {
      fetchClaim();
    }
  }, [claimId, trackCaseViewed,scopedFetch,assertCurrent]);

  const handleUploadComplete = (attachment: ClaimAttachment) => {
    // Refresh claim data to show new attachment
    if (claim) {
      setClaim({
        ...claim,
        attachments: [...(claim.attachments || []), attachment],
      });
    }
  };

  const handleDeleteComplete = (url: string) => {
    // Update claim data to remove deleted attachment
    if (claim) {
      setClaim({
        ...claim,
        attachments: (claim.attachments || []).filter((a) => a.url !== url),
      });
    }
  };

  if (loading) {
    return (
      <div className="p-6 md:p-10 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">{t('claims.loadingDetails')}</p>
        </div>
      </div>
    );
  }

  if (error || !claim) {
    return (
      <div className="p-6 md:p-10 flex items-center justify-center">
        <Card className="max-w-md">
          <CardContent className="p-6 text-center">
            <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold text-gray-900 mb-2">
              {unavailable ? t('claimsPage.notAvailableTitle') : t('errors.loadingError')}
            </h2>
            <p className="text-gray-600 mb-4">
              {unavailable ? t('claimsPage.notAvailableBody') : (error || t('claims.notFound'))}
            </p>
            <Link href={`/${locale}/dashboard/claims`}>
              <Button>{t('claims.backToClaims')}</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const statusInfo = claim.resolutionOutcome === 'escalated_to_grievance' ? { label: locale.startsWith('fr') ? 'Transféré au grief formel' : 'Referred to formal grievance', color: 'bg-blue-100 text-blue-800' } : statusLabels[claim.status] || { label: claim.status, color: 'bg-gray-100 text-gray-800' };
  const priorityInfo = priorityLabels[claim.priority] || { label: claim.priority, color: 'bg-gray-100 text-gray-700' };

  return (
    <div className="p-6 md:p-10">
      <div className="max-w-5xl mx-auto">
        {claim.resolutionOutcome === 'escalated_to_grievance' && !claim.formalGrievanceId && <Card className="mb-6"><CardContent className="pt-6">{locale.startsWith('fr') ? 'Un renvoi au grief formel est consigné. Le lien vérifié n’est pas disponible pour ce dossier ; un responsable doit le rapprocher. Ce renvoi n’est pas un règlement.' : 'A formal referral is recorded. Its verified continuation link is unavailable and needs case-handler reconciliation. This referral is not a settlement.'}</CardContent></Card>}
        {claim.formalGrievanceId && <Card className="mb-6"><CardContent className="space-y-3 pt-6"><p>{locale.startsWith('fr') ? 'Le traitement se poursuit dans le grief formel. Ce renvoi n’a pas réglé ni fermé ce grief ; consultez son état actuel.' : 'Further case work is recorded in the formal grievance. This referral did not settle or close that matter; open its record for the current status.'}</p><Link className="underline" href={`/${locale}/dashboard/grievances/${claim.formalGrievanceId}`}>{locale.startsWith('fr') ? 'Ouvrir le grief formel' : 'Open formal grievance'}</Link></CardContent></Card>}
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-8"
        >
          <Link href={`/${locale}/dashboard/claims`}>
            <button className="flex items-center gap-2 text-gray-600 hover:text-gray-900 mb-4 transition-colors">
              <ArrowLeft size={20} />
              {t('claims.backToClaims')}
            </button>
          </Link>
          
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 basis-full sm:basis-auto sm:flex-1">
              <h1 className="text-3xl font-bold text-gray-900 mb-2">{claim.claimNumber ?? t('claims.claimDetails')}</h1>
              {claim.claimType && <p className="text-gray-600">{claimTypeLabels[claim.claimType] || claim.claimType}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <span className={`shrink-0 whitespace-nowrap px-3 py-1 rounded-full text-sm font-medium ${statusInfo.color}`}>
                {statusInfo.label}
              </span>
              <span className={`shrink-0 whitespace-nowrap px-3 py-1 rounded-full text-sm font-medium ${priorityInfo.color}`}>
                {priorityInfo.label}
              </span>
            </div>
          </div>
        </motion.div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main Content */}
          <div className="lg:col-span-2 space-y-6">
            {/* Claim Details */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 }}
            >
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <FileText size={20} className="text-blue-600" />
                    {t('claims.claimDetails')}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <label className="text-sm font-medium text-gray-500">{t('claims.incidentDescription')}</label>
                    <p className="text-gray-900 mt-1">{recorded(claim.description)}</p>
                  </div>
                  
                  <div>
                    <label className="text-sm font-medium text-gray-500">{t('claims.desiredOutcome')}</label>
                    <p className="text-gray-900 mt-1">{recorded(claim.desiredOutcome)}</p>
                  </div>

                  {claim.witnessesPresent && claim.witnessDetails && (
                    <div>
                      <label className="text-sm font-medium text-gray-500">{t('claims.witnesses')}</label>
                      <p className="text-gray-900 mt-1">{claim.witnessDetails}</p>
                    </div>
                  )}
                </CardContent>
              </Card>
            </motion.div>

            {organizationId && <CaseProcedureConsole caseId={claim.claimId} caseKind="claim" organizationId={organizationId} initialAccessProbe />}
            {organizationId && <CaseIncidentPanel organizationId={organizationId} caseId={claim.claimId} caseKind="claim" />}

            {/* File Attachments */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2 }}
            >
              <Card>
                <CardHeader>
                  <CardTitle>{t('claims.attachments')}</CardTitle>
                </CardHeader>
                <CardContent>
                  <FileUpload
                    claimId={claim.claimId}
                    existingAttachments={claim.attachments || []}
                    onUploadComplete={handleUploadComplete}
                    onDeleteComplete={handleDeleteComplete}
                    maxFiles={10}
                    disabled={Boolean(claim.formalGrievanceId)}
                  />
                </CardContent>
              </Card>
            </motion.div>
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            {/* Jurisdiction & Deadline Information */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.25 }}
            >
              <CaseDeadlines caseId={claim.claimId} />
            </motion.div>

            {/* Case activity */}
            {(activity.length > 0 || activityFailed) && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.35 }}
              >
                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg">{t('claims.statusHistory')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {activityFailed ? (
                      <p role="alert" className="text-sm text-red-600" data-testid="case-activity-error">{t('claims.activityLoadFailed')}</p>
                    ) : (
                    <div className="space-y-4" data-testid="case-activity">
                      {activity.map((item, index: number) => (
                        <div key={item.id || index} className="border-l-2 border-gray-200 pl-4 pb-4 last:pb-0">
                          {item.timestamp && (
                            <span className="text-xs text-gray-500">
                              {instantDay(item.timestamp)}
                            </span>
                          )}
                          {item.description && (
                            <p className="text-sm text-gray-700 mt-1">{item.description}</p>
                          )}
                        </div>
                      ))}
                    </div>
                    )}
                  </CardContent>
                </Card>
              </motion.div>
            )}



            {/* Incident Information */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.4 }}
            >
              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">{t('claims.incidentInfo')}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-start gap-3">
                    <Calendar size={18} className="text-gray-400 mt-0.5" />
                    <div>
                      <p className="text-sm font-medium text-gray-500">{t('claims.incidentDate')}</p>
                      <p className="text-gray-900">{claim.incidentDate ? formatDay(claim.incidentDate, locale, 'numeric') : t('claims.incidentDateNotRecorded')}</p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3">
                    <MapPin size={18} className="text-gray-400 mt-0.5" />
                    <div>
                      <p className="text-sm font-medium text-gray-500">{t('claims.location')}</p>
                      <p className="text-gray-900">{recorded(claim.location)}</p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3">
                    <Clock size={18} className="text-gray-400 mt-0.5" />
                    <div>
                      <p className="text-sm font-medium text-gray-500">{t('claims.submitted')}</p>
                      <p className="text-gray-900">{instantDay(claim.createdAt)}</p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3">
                    <Clock size={18} className="text-gray-400 mt-0.5" />
                    <div>
                      <p className="text-sm font-medium text-gray-500">{t('claims.lastUpdated')}</p>
                      <p className="text-gray-900">{instantDay(claim.updatedAt)}</p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </motion.div>


          </div>
        </div>
      </div>
    </div>
  );
}
