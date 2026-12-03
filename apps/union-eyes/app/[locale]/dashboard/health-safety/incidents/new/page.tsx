/**
 * Health & Safety - New Incident Report Page
 * 
 * Dedicated page for reporting new workplace safety incidents
 * with comprehensive incident report form
 * 
 * @page app/[locale]/dashboard/health-safety/incidents/new/page.tsx
 */

"use client";


export const dynamic = 'force-dynamic';
import { motion } from "framer-motion";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect,useRef,useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useOrganizationId } from "@/lib/hooks/use-organization";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FileWarning, ArrowLeft, AlertCircle } from "lucide-react";
import { IncidentReportForm, type IncidentFormData } from "@/components/health-safety/IncidentReportForm";
import { incidentFormCopy, localizedIncidentFailure } from "@/components/health-safety/incident-form-copy";
import { toIncidentRequest } from "@/components/health-safety/incident-payload";
import { IncidentCaseContext, incidentBoundaryCopy } from "@/components/health-safety/IncidentCaseContext";
import type { IncidentCaseBinding } from "@/lib/health-safety/incident-authority";
import { envelopeData, isRecord, readApiError } from "@/lib/client/api-envelope";
import { toast } from "sonner";
import { logger } from '@/lib/logger';

export default function NewIncidentPage() {
  const t = useTranslations("newIncidentPage");
  const router = useRouter();
  const organizationId = useOrganizationId();
  const locale = useLocale();
  const boundary = incidentBoundaryCopy(locale);
  const incidentCopy = incidentFormCopy(locale);
  const activeOrganization=useRef<string|null>(organizationId??null);
  useEffect(()=>{activeOrganization.current=organizationId??null;return()=>{activeOrganization.current=null}},[organizationId]);
  const [caseSelection, setCaseSelection] = useState<{ organizationId: string; binding?: IncidentCaseBinding }>();
  const caseBinding = caseSelection?.organizationId === organizationId ? caseSelection.binding : undefined;
  const setCaseBinding = (binding: IncidentCaseBinding | undefined) => { if (organizationId) setCaseSelection({ organizationId, binding }); };
  const [receipt, setReceipt] = useState<{ organizationId: string; incidentNumber: string; caseBound: boolean } | null>(null);
  const currentReceipt = receipt?.organizationId === organizationId ? receipt : null;

  const handleSubmit = async (data: IncidentFormData) => {
    // The body names no organization (the route takes the caller's own and refuses a body that names one) and carries only fields it stores.
    const body = toIncidentRequest(data);
    try {
      const res = await fetch('/api/health-safety/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-ue-expected-organization': organizationId ?? '' },
        body: JSON.stringify({ ...body, ...(caseBinding ? { caseBinding } : {}) }),
      });

      if(activeOrganization.current!==organizationId)return;
      if (!res.ok) {
        throw new Error(localizedIncidentFailure(res.status, locale, await readApiError(res, t("errors.submitFailed"))));
      }
      let payload: ReturnType<typeof envelopeData>;
      try { payload = envelopeData(await res.json()); }
      catch { throw new Error(incidentCopy.noReceipt); }
      if (payload.scope !== 'submission_receipt' || !isRecord(payload.receipt) || payload.receipt.submitted !== true || typeof payload.receipt.incidentNumber !== 'string' || typeof payload.receipt.caseBound !== 'boolean' || !organizationId) {
        throw new Error(incidentCopy.noReceipt);
      }
      if(payload.receipt.caseBound!==Boolean(caseBinding))throw new Error(incidentCopy.caseMismatch);
      const followup=payload.receipt.followup;
      if(!caseBinding&&(!isRecord(followup)||typeof followup.id!=='string'||followup.authorityState!=='authority_pending'||followup.ownerAssigned!==false||followup.acknowledged!==false))throw new Error(incidentCopy.noFollowup);
      if(activeOrganization.current!==organizationId)return;
      setReceipt({ organizationId, incidentNumber: payload.receipt.incidentNumber, caseBound: payload.receipt.caseBound });
    } catch (error) {
      logger.error("Failed to submit incident report:", error);
      // The form shows this, and stays open with what was typed.
      if (error instanceof TypeError) throw new Error(incidentCopy.responseLost);
      throw error;
    }

    toast.success(t("toast.success.title"), {
      description: boundary.receiptDescription,
    });

    // Stay on the actual privacy-safe receipt: intake alone does not confer a right to read the report.
  };

  const handleCancel = () => {
    router.push("/dashboard/health-safety/incidents");
  };

  if (!organizationId) {
    return (
      <div className="flex items-center justify-center p-8">
        <Card className="max-w-md">
          <CardContent className="pt-6 text-center">
            <AlertCircle className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
            <h2 className="text-2xl font-bold mb-2">{t("noOrg.title")}</h2>
            <p className="text-muted-foreground mb-4">
              {t("noOrg.description")}
            </p>
            <Link href="/dashboard/health-safety">
              <Button>{t("noOrg.returnButton")}</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 lg:p-8">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Page Header */}
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
        >
          <Link href="/dashboard/health-safety/incidents">
            <Button variant="ghost" size="sm" className="gap-2 mb-4">
              <ArrowLeft className="h-4 w-4" />
              {t("backToIncidents")}
            </Button>
          </Link>

          <div className="flex items-start gap-4">
            <div className="bg-blue-100 dark:bg-blue-900 p-3 rounded-lg">
              <FileWarning className="h-8 w-8 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <h1 className="text-3xl md:text-4xl font-bold text-gray-900 dark:text-white">
                {t("title")}
              </h1>
              <p className="text-gray-600 dark:text-gray-400 mt-2">
                {boundary.intakeDescription}
              </p>
            </div>
          </div>
        </motion.div>

        {/* Important Notice */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.1 }}
        >
          <Card className="bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800">
            <CardContent className="pt-6">
              <div className="flex gap-3">
                <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-2 text-sm">
                  <p className="font-semibold text-amber-900 dark:text-amber-100">
                    {t("notice.title")}
                  </p>
                  <ul className="list-disc list-inside space-y-1 text-amber-800 dark:text-amber-200">
                    <li>{t("notice.items.emergency")}</li>
                    <li>{boundary.noticePolicy}</li>
                    <li>{t("notice.items.detail")}</li>
                    <li>{t("notice.items.anonymous")}</li>
                  </ul>
                </div>
              </div>
            </CardContent>
          </Card>
        </motion.div>

        {/* Incident Report Form */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.2 }}
        >
          <Card className="bg-white/80 backdrop-blur-sm">
            <CardHeader>
              <CardTitle>{t("form.title")}</CardTitle>
              <CardDescription>
                {t("form.description")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {currentReceipt ? <div role="status" className="space-y-3"><h2>{boundary.receipt}: {currentReceipt.incidentNumber}</h2><p>{currentReceipt.caseBound ? boundary.boundReceipt : boundary.unboundReceipt}</p><Button onClick={handleCancel}>{t("backToIncidents")}</Button></div> : <div key={organizationId} className="space-y-4">
                <IncidentCaseContext key={organizationId} organizationId={organizationId} value={caseBinding} onChange={setCaseBinding}/>
                <IncidentReportForm locale={locale} onSubmit={handleSubmit} onCancel={handleCancel}/>
              </div>}
            </CardContent>
          </Card>
        </motion.div>
      </div>
    </div>
  );
}
