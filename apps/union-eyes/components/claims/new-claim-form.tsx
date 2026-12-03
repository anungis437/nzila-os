"use client";

import { useState, useRef, useEffect } from "react";
import { motion } from "framer-motion";
import { useRouter } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import { useUser } from '@nzila/platform-auth/entra/client';
import { 
  Mic, 
  MicOff, 
  FileText, 
  AlertCircle, 
  CheckCircle,
  Calendar,
  MapPin,
  Users,
  Upload,
  X,
  Loader2,
  ArrowLeft,
  Info
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/components/ui/use-toast";
import { usePilotTracking } from "@/lib/hooks/use-pilot-tracking";
import { ApiShapeError, isRecord } from "@/lib/client/api-envelope";
import { RequestFailure, isUnconfirmedWrite, requestFailureText, responseFailure } from '@/lib/client/request-failure';
import { caseIntakeResponse } from "@/lib/client/case-intake-response";
import { dayOf } from "@/lib/client/day";
import { incrementPilotCaseCount } from "@/components/pilot/pilot-feedback-widget";
import Link from "next/link";
import { VoiceDisclosurePrompt, useVoiceDisclosure } from "@/components/voice-disclosure-consent";

type CasePriority = "low" | "medium" | "high" | "urgent";

const categoryToCaseType: Record<string, string> = {
  "Wage & Hour": "wage_dispute",
  Safety: "safety",
  Scheduling: "discipline",
  Discrimination: "discrimination",
  Harassment: "harassment",
  Benefits: "benefits_denial",
  Grievance: "discipline",
  "Working Conditions": "contracting",
  Other: "other",
  wageHour: "wage_dispute",
  safety: "safety",
  scheduling: "discipline",
  discrimination: "discrimination",
  harassment: "harassment",
  benefits: "benefits_denial",
  grievance: "discipline",
  workingConditions: "contracting",
  other: "other",
};

const priorityToIntakePriority: Record<CasePriority, "low" | "medium" | "high" | "critical"> = {
  low: "low",
  medium: "medium",
  high: "high",
  urgent: "critical",
};

export interface NewClaimFormProps {
  /** Voice transcription is a steward-and-above capability on the API; members never see the control. */
  canUseVoice: boolean;
  /** Members land on the case they just filed; staff return to the intake queue. */
  landOnSubmittedCase: boolean;
  returnPath: string;
}

export function NewClaimForm({ canUseVoice, landOnSubmittedCase, returnPath }: NewClaimFormProps) {
  const t = useTranslations();
  const failure = useTranslations('requestFailures');
  const locale = useLocale();
  const returnHref = `/${locale}${returnPath}`;
  const router = useRouter();
  const { user } = useUser();
  const { toast } = useToast();
  const { trackCaseCreated } = usePilotTracking();

  const categories = [
    { key: "wageHour", label: t('categories.wageHour'), original: "Wage & Hour" },
    { key: "safety", label: t('categories.safety'), original: "Safety" },
    { key: "scheduling", label: t('categories.scheduling'), original: "Scheduling" },
    { key: "discrimination", label: t('categories.discrimination'), original: "Discrimination" },
    { key: "harassment", label: t('categories.harassment'), original: "Harassment" },
    { key: "benefits", label: t('categories.benefits'), original: "Benefits" },
    { key: "grievance", label: t('categories.grievance'), original: "Grievance" },
    { key: "workingConditions", label: t('categories.workingConditions'), original: "Working Conditions" },
    { key: "other", label: t('categories.other'), original: "Other" }
  ];
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const submissionPending = useRef(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(null);
  // Members are not offered voice transcription, so they never request its notice.
  const disclosure = useVoiceDisclosure(canUseVoice);
  // Until React hydrates, typed values are not in form state and a submit would fail validation silently; keep submission
  // off until then and expose the state for automated journeys.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => { setHydrated(true); }, []);
  const disclosureRef = useRef(disclosure);
  useEffect(() => { disclosureRef.current = disclosure; }, [disclosure]);
  const timerRef = useRef<NodeJS.Timeout | undefined>(undefined);

  // Form state
  const [formData, setFormData] = useState({
    title: "",
    description: "",
    category: "",
    priority: "medium" as CasePriority,
    location: "",
    date: "",
    witnesses: "",
    isAnonymous: false,
    documents: [] as File[],
  });

  const [errors, setErrors] = useState<Record<string, string>>({});

  // The MediaRecorder final chunk arrives in onstop, not synchronously after stop().
  // Recheck the latest disclosure state before sending any audio externally.
  const toggleRecording = async () => {
    if (isRecording) {
      setIsRecording(false);
      if (timerRef.current) clearInterval(timerRef.current);
      if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
      setRecordingTime(0);
      return;
    }

    if (!disclosure.ready) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = event => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        const current = disclosureRef.current;
        if (!current.ready || chunks.length === 0) return;
        try {
          const audioBlob = new Blob(chunks, { type: recorder.mimeType.split(';')[0] || 'audio/webm' });
          const form = new FormData();
          form.append('audio', audioBlob, 'recording.webm');
          if (!current.appendDisclosure(form)) return;
          const response = await fetch('/api/voice/transcribe', { method: 'POST', body: form });
          if (!response.ok) throw new Error('transcription refused');
          const body: unknown = await response.json().catch(() => null);
          const transcript = isRecord(body) && typeof body.text === 'string' ? body.text.trim() : '';
          if (!transcript) throw new Error('empty transcript');
          setFormData(prev => ({
            ...prev,
            description: prev.description + (prev.description ? '\n\n' : '') +
              'Voice Recording Transcript:\n' + transcript,
          }));
        } catch (_error) {
          toast({ variant: 'destructive', title: t('claims.transcriptionFailed') });
        }
      };
      recorder.start();
      setMediaRecorder(recorder);
      setIsRecording(true);
      setRecordingTime(0);
      timerRef.current = setInterval(() => setRecordingTime(prev => prev + 1), 1000);
    } catch (_error) {
      toast({ variant: 'destructive', title: t('claims.microphoneAccessDenied') });
    }
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  // Password sessions have no Entra email on the client user, so read it from the session.
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: { user?: { email?: string } } | null) => {
        if (!cancelled && payload?.user?.email) setSessionEmail(payload.user.email);
      })
      .catch(() => {
        // The prefilled contact e-mail is a convenience: when the session cannot be read the field is simply left for the member to fill in.
      });
    return () => { cancelled = true; };
  }, []);

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const newFiles = Array.from(e.target.files);
      setFormData(prev => ({
        ...prev,
        documents: [...prev.documents, ...newFiles]
      }));
    }
  };

  const removeFile = (index: number) => {
    setFormData(prev => ({
      ...prev,
      documents: prev.documents.filter((_, i) => i !== index)
    }));
  };

  const validateForm = () => {
    const newErrors: Record<string, string> = {};

    if (!formData.title.trim()) newErrors.title = t('validation.titleRequired');
    if (!formData.description.trim()) newErrors.description = t('validation.descriptionRequired');
    if (!formData.category) newErrors.category = t('validation.categoryRequired');
    if (!formData.date) newErrors.date = t('validation.dateRequired');

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (submissionPending.current || unconfirmed) return;
    if (!validateForm()) {
      return;
    }

    submissionPending.current = true;
    setIsSubmitting(true);

    try {
      let submittingUserId = user?.id ?? null;
      if (!submittingUserId) {
        const meResponse = await fetch('/api/auth/me', { cache: 'no-store' }).catch(() => null);
        if (meResponse?.ok) {
          const mePayload = await meResponse.json().catch(() => null) as { user?: { id?: string } } | null;
          submittingUserId = mePayload?.user?.id ?? null;
        }
      }

      if (!submittingUserId) {
        throw new RequestFailure(401);
      }

      const claimData = {
        memberId: submittingUserId,
        title: formData.title,
        caseType: categoryToCaseType[formData.category] || "other",
        priority: priorityToIntakePriority[formData.priority],
        incidentDate: formData.date,
        location: formData.location || "Not specified",
        description: formData.description,
        desiredOutcome: `Resolution requested for: ${formData.title}`,
        witnesses: formData.witnesses || undefined,
        isAnonymous: formData.isAnonymous,
      };

      const response = await fetch("/api/cases/intake", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(claimData),
      });

      if (!response.ok) {
        throw await responseFailure(response);
      }

      const result: unknown = await response.json();
      const receipt = caseIntakeResponse.safeParse(result);
      const claimId = receipt.success ? receipt.data.claimId : null;

      if (!claimId) {
        throw new ApiShapeError('missing case receipt');
      }

      // Track for pilot observability + feedback widget
      try { trackCaseCreated(claimId); incrementPilotCaseCount(); } catch { /* Optional telemetry cannot undo a confirmed filing. */ }

      let failedUploads = 0;
      if (formData.documents.length > 0) {
        const uploads = await Promise.allSettled(formData.documents.map(async (file) => {
          const uploadFormData = new FormData();
          uploadFormData.append("file", file);

          const uploadResponse = await fetch(`/api/cases/${claimId}/evidence`, {
            method: "POST",
            body: uploadFormData,
          });

          if (!uploadResponse.ok) {
            throw new Error(`Failed to upload ${file.name}`);
          }
        }));
        // The case already exists, so an upload failure must not look like a failed submission
        // (a retry would only file a duplicate).
        failedUploads = uploads.filter((u) => u.status === "rejected").length;
      }

      setIsSubmitting(false);
      setShowSuccess(true);
      if (failedUploads > 0) {
        toast({ variant: "destructive", title: t('claims.attachmentsPartial', { count: failedUploads }) });
      }

      // Redirect after success
      setTimeout(() => {
        router.push(landOnSubmittedCase ? `/${locale}/dashboard/claims/${claimId}` : returnHref);
      }, failedUploads > 0 ? 4000 : 2000);
    } catch (error) {
      setIsSubmitting(false);
      setUnconfirmed(isUnconfirmedWrite(error));
      toast({
        variant: 'destructive',
        title: failure('title'),
        description: requestFailureText(error, failure, failure('unconfirmed'), 'write'),
      });
    } finally {
      submissionPending.current = false;
    }
  };

  if (showSuccess) {
    return (
      <div className="p-6 md:p-10 flex items-center justify-center">
        <motion.div
          initial={{ scale: 0.8, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className="text-center"
        >
          <div className="inline-flex items-center justify-center w-20 h-20 rounded-full bg-green-100 mb-6">
            <CheckCircle size={48} className="text-green-600" />
          </div>
          <h2 className="text-3xl font-bold text-gray-900 mb-3">{t('claims.submitSuccess')}</h2>
          <p className="text-gray-600 mb-2">{t('claims.submitSuccessMessage')}</p>
          <p className="text-sm text-gray-500">{t('claims.redirecting')}</p>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="p-6 md:p-10">
      <div className="max-w-4xl mx-auto">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-8"
        >
          {/* One interactive element: a link styled as the back control, not a button nested in a link. */}
          <Link href={returnHref} className="inline-flex items-center gap-2 text-gray-600 hover:text-gray-900 mb-4 transition-colors">
            <ArrowLeft size={20} aria-hidden="true" />
            {t('claims.backToClaims')}
          </Link>
          <h1 className="text-4xl font-bold text-gray-900 mb-2">{t('claims.submitNewCase')}</h1>
          <p className="text-gray-600 text-lg">{t('claims.tellUsWhat')}</p>
        </motion.div>

        {/* Voice Recording Card */}
        {canUseVoice && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.1 }}
          className="mb-6"
        >
          <Card className="border-white/50 bg-white/80 backdrop-blur-sm shadow-lg">
            <CardContent className="p-8">
              <div className="text-center">
                <h3 className="text-lg font-semibold text-gray-900 mb-4">{t('claims.voiceRecording')}</h3>
                <p className="text-sm text-gray-600 mb-6">
                  {t('claims.voiceRecordingInstructions')}
                </p>
                
                <VoiceDisclosurePrompt disclosure={disclosure} />
                <motion.button
                  onClick={toggleRecording}
                  type="button"
                  disabled={!isRecording && !disclosure.ready}
                  aria-disabled={!isRecording && !disclosure.ready}
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.95 }}
                  className={`inline-flex items-center justify-center w-20 h-20 rounded-full shadow-lg transition-all ${
                    isRecording 
                      ? "bg-red-500 hover:bg-red-600 animate-pulse" 
                      : "bg-linear-to-br from-blue-600 to-blue-700 hover:shadow-xl"
                  }`}
                >
                  {isRecording ? (
                    <MicOff size={32} className="text-white" />
                  ) : (
                    <Mic size={32} className="text-white" />
                  )}
                </motion.button>

                {isRecording && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="mt-4"
                  >
                    <div className="inline-flex items-center gap-2 px-4 py-2 bg-red-100 text-red-700 rounded-full font-mono text-lg font-semibold">
                      <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse"></div>
                      {t('claims.recording')}: {formatTime(recordingTime)}
                    </div>
                  </motion.div>
                )}
              </div>
            </CardContent>
          </Card>
        </motion.div>
        )}

        {/* Case Form */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.2 }}
        >
          <Card className="border-white/50 bg-white/80 backdrop-blur-sm shadow-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <FileText size={20} className="text-blue-600" />
                {t('claims.caseDetails')}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              {unconfirmed && <div role="alert" className="mb-4 space-y-2 rounded border border-red-300 p-4 text-sm">
                <p>{failure('unconfirmed')}</p>
                <Link className="inline-block min-h-11 underline" href={returnHref}>{failure('reviewCases')}</Link>
              </div>}
              <form onSubmit={handleSubmit} className="space-y-6" data-testid="new-claim-form" data-hydrated={hydrated ? 'true' : 'false'}>
                {/* Title */}
                <div>
                  <label htmlFor="new-case-title" className="block text-sm font-semibold text-gray-900 mb-2">
                    {t('forms.caseTitle')} *
                  </label>
                  <input id="new-case-title"
                    type="text"
                    value={formData.title}
                    onChange={(e) => setFormData(prev => ({ ...prev, title: e.target.value }))}
                    placeholder={t('forms.caseTitlePlaceholder')}
                    className={`w-full px-4 py-3 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                      errors.title ? "border-red-500" : "border-gray-300"
                    }`}
                  />
                  {errors.title && (
                    <p className="text-sm text-red-600 mt-1 flex items-center gap-1">
                      <AlertCircle size={14} />
                      {errors.title}
                    </p>
                  )}
                </div>

                {/* Category and Priority */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="new-case-category" className="block text-sm font-semibold text-gray-900 mb-2">
                      {t('forms.category')} *
                    </label>
                    <select id="new-case-category"
                      value={formData.category}
                      onChange={(e) => setFormData(prev => ({ ...prev, category: e.target.value }))}
                      className={`w-full px-4 py-3 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                        errors.category ? "border-red-500" : "border-gray-300"
                      }`}
                    >
                      <option value="">{t('forms.selectCategory')}</option>
                      {categories.map(cat => (
                        <option key={cat.key} value={cat.original}>{cat.label}</option>
                      ))}
                    </select>
                    {errors.category && (
                      <p className="text-sm text-red-600 mt-1 flex items-center gap-1">
                        <AlertCircle size={14} />
                        {errors.category}
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="new-case-priority" className="block text-sm font-semibold text-gray-900 mb-2">
                      {t('priority.label')} *
                    </label>
                    <select id="new-case-priority"
                      value={formData.priority}
                      onChange={(e) => setFormData(prev => ({ ...prev, priority: e.target.value as CasePriority }))}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="low">{t('priority.low')}</option>
                      <option value="medium">{t('priority.medium')}</option>
                      <option value="high">{t('priority.high')}</option>
                      <option value="urgent">{t('priority.urgent')}</option>
                    </select>
                  </div>
                </div>

                {/* Description */}
                <div>
                  <label htmlFor="new-case-description" className="block text-sm font-semibold text-gray-900 mb-2">
                    {t('forms.detailedDescription')} *
                  </label>
                  <textarea id="new-case-description"
                    value={formData.description}
                    onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                    placeholder={t('forms.descriptionPlaceholder')}
                    rows={6}
                    className={`w-full px-4 py-3 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                      errors.description ? "border-red-500" : "border-gray-300"
                    }`}
                  />
                  <div className="mt-2 p-3 bg-blue-50 rounded-md border border-blue-100">
                    <div className="flex items-start gap-2">
                      <Info size={16} className="text-blue-600 mt-0.5 shrink-0" />
                      <div>
                        <p className="text-sm font-medium text-blue-900">{t('forms.whatToInclude')}</p>
                        <ul className="mt-1 space-y-0.5 text-xs text-blue-800 list-disc list-inside">
                          <li>{t('forms.whatHappenedWhen')}</li>
                          <li>{t('forms.whoInvolved')}</li>
                          <li>{t('forms.whereTookPlace')}</li>
                          <li>{t('forms.anyWitnessesDocumentation')}</li>
                          <li>{t('forms.howAffected')}</li>
                        </ul>
                      </div>
                    </div>
                  </div>
                  {errors.description && (
                    <p className="text-sm text-red-600 mt-1 flex items-center gap-1">
                      <AlertCircle size={14} />
                      {errors.description}
                    </p>
                  )}
                </div>

                {/* Date and Location */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="new-case-incident-date" className="block text-sm font-semibold text-gray-900 mb-2">
                      <Calendar size={16} className="inline mr-1" />
                      {t('forms.whenOccurred')} *
                    </label>
                    <input id="new-case-incident-date"
                      type="date"
                      value={formData.date}
                      onChange={(e) => setFormData(prev => ({ ...prev, date: e.target.value }))}
                      max={dayOf()}
                      className={`w-full px-4 py-3 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                        errors.date ? "border-red-500" : "border-gray-300"
                      }`}
                    />
                    {errors.date && (
                      <p className="text-sm text-red-600 mt-1 flex items-center gap-1">
                        <AlertCircle size={14} />
                        {errors.date}
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="new-case-location" className="block text-sm font-semibold text-gray-900 mb-2">
                      <MapPin size={16} className="inline mr-1" />
                      {t('forms.location')}
                    </label>
                    <input id="new-case-location"
                      type="text"
                      value={formData.location}
                      onChange={(e) => setFormData(prev => ({ ...prev, location: e.target.value }))}
                      placeholder={t('forms.locationPlaceholder')}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                {/* Witnesses */}
                <div>
                  <label htmlFor="new-case-witnesses" className="block text-sm font-semibold text-gray-900 mb-2">
                    <Users size={16} className="inline mr-1" />
                    {t('forms.witnesses')}
                  </label>
                  <input id="new-case-witnesses"
                    type="text"
                    value={formData.witnesses}
                    onChange={(e) => setFormData(prev => ({ ...prev, witnesses: e.target.value }))}
                    placeholder={t('forms.witnessesPlaceholder')}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Anonymous filing (lib/cases/claim-identity.ts decides who still sees the member) */}
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    id="file-anonymously"
                    checked={formData.isAnonymous}
                    onChange={(e) => setFormData(prev => ({ ...prev, isAnonymous: e.target.checked }))}
                    aria-describedby="file-anonymously-help"
                    className="mt-1 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div>
                    <label htmlFor="file-anonymously" className="block text-sm font-semibold text-gray-900">
                      {t('forms.fileAnonymously')}
                    </label>
                    <p id="file-anonymously-help" className="text-sm text-gray-600">
                      {t('forms.fileAnonymouslyHelp')}
                    </p>
                  </div>
                </div>

                {/* File Upload */}
                <div>
                  <label className="block text-sm font-semibold text-gray-900 mb-2">
                    <Upload size={16} className="inline mr-1" />
                    {t('forms.supportingDocs')}
                  </label>
                  <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center hover:border-blue-400 transition-colors">
                    <input
                      type="file"
                      multiple
                      onChange={handleFileUpload}
                      className="hidden"
                      id="file-upload"
                    />
                    <label htmlFor="file-upload" className="cursor-pointer">
                      <Upload size={32} className="mx-auto text-gray-400 mb-2" />
                      <p className="text-sm text-gray-600">
                        {t('forms.uploadInstructions')}
                      </p>
                      <p className="text-xs text-gray-500 mt-1">
                        {t('forms.uploadFormats')}
                      </p>
                    </label>
                  </div>

                  {/* File List */}
                  {formData.documents.length > 0 && (
                    <div className="mt-3 space-y-2">
                      {formData.documents.map((file, index) => (
                        <div key={index} className="flex items-center justify-between p-3 bg-blue-50 rounded-lg">
                          <span className="text-sm text-gray-700 truncate flex-1">{file.name}</span>
                          <button
                            type="button"
                            onClick={() => removeFile(index)}
                            aria-label={t('claims.removeAttachment', { name: file.name })}
                            className="ml-2 p-1 hover:bg-blue-200 rounded transition-colors"
                          >
                            <X size={16} className="text-gray-600" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Submit Button */}
                <div className="flex flex-col gap-3 pt-4 sm:flex-row sm:gap-4">
                  <motion.button
                    type="submit"
                    disabled={isSubmitting || unconfirmed || !hydrated}
                    whileHover={{ scale: isSubmitting ? 1 : 1.02 }}
                    whileTap={{ scale: isSubmitting ? 1 : 0.98 }}
                    className="min-w-0 flex-1 whitespace-normal px-6 py-4 bg-linear-to-r from-blue-600 to-blue-700 text-white rounded-lg font-semibold shadow-lg hover:shadow-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 size={20} className="animate-spin" />
                        {t('forms.submitting')}
                      </>
                    ) : (
                      <>
                        <CheckCircle size={20} />
                        {t('forms.submitCase')}
                      </>
                    )}
                  </motion.button>

                  <Link href={returnHref} className="w-full sm:w-auto sm:shrink-0">
                    <button
                      type="button"
                      className="w-full px-6 py-4 bg-white border-2 border-gray-300 text-gray-700 rounded-lg font-semibold hover:bg-gray-50 transition-colors"
                    >
                      {t('common.cancel')}
                    </button>
                  </Link>
                </div>
                <p className="text-xs text-gray-600 text-center pt-1">{t('forms.editAnytime')}</p>
              </form>
            </CardContent>
          </Card>
        </motion.div>

        {/* Privacy Notice */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.4 }}
          className="mt-6 text-center text-sm text-gray-500"
        >
          <p>
            {t('forms.privacyNotice')} <strong>{user?.primaryEmailAddress?.emailAddress ?? sessionEmail}</strong>
          </p>
        </motion.div>
      </div>
    </div>
  );
}
