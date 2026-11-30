export const dynamic = 'force-dynamic';

import { Metadata } from "next";
import { Suspense } from "react";
import { requireUser, hasMinRole } from "@/lib/api-auth-guard";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { RuleAdministrationConsole } from '@/components/procedure/rule-administration-console';
import { PROCEDURAL_RULES_READ_MIN_ROLE, PROCEDURAL_RULES_DRAFT_MIN_ROLE, PROCEDURAL_RULES_ADOPT_MIN_ROLE } from '@/lib/procedural-rules/route-support';
import { AgreementSourceConsole } from '@/components/bargaining/agreement-source-console';
import { NegotiationDashboard } from "@/components/bargaining/NegotiationDashboard";
import { Skeleton } from "@/components/ui/skeleton";

type PageProps = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "bargainingPage" });
  return {
    title: t("metaTitle"),
    description: t("metaDescription"),
  };
}

async function BargainingDashboardContent() {
  const user = await requireUser();
  
  // Require bargaining_committee level (40) or higher
  const hasAccess = await hasMinRole("bargaining_committee");
  
  if (!hasAccess) {
    redirect("/dashboard");
  }

  const organizationId = user.organizationId;
  if (!organizationId) redirect('/dashboard');
  const canManageAgreements = await hasMinRole('steward');
  const canReadProcedure = await hasMinRole(PROCEDURAL_RULES_READ_MIN_ROLE);
  const canDraftProcedure = await hasMinRole(PROCEDURAL_RULES_DRAFT_MIN_ROLE);
  const canAdoptProcedure = await hasMinRole(PROCEDURAL_RULES_ADOPT_MIN_ROLE);

  return (
    <div className="container mx-auto py-8 px-4">
      <NegotiationDashboard organizationId={organizationId} />
      <AgreementSourceConsole key={organizationId} userId={user.userId} organizationId={organizationId} canManage={canManageAgreements} />
      {canReadProcedure && <RuleAdministrationConsole key={`procedure:${organizationId}:${user.userId}`} organizationId={organizationId} userId={user.userId} canDraft={canDraftProcedure} canAdopt={canAdoptProcedure} />}
    </div>
  );
}

export default function BargainingPage() {
  return (
    <Suspense fallback={<LoadingDashboard />}>
      <BargainingDashboardContent />
    </Suspense>
  );
}

function LoadingDashboard() {
  return (
    <div className="container mx-auto py-8 px-4 space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <Skeleton className="h-10 w-64 mb-2" />
          <Skeleton className="h-4 w-96" />
        </div>
        <Skeleton className="h-10 w-40" />
      </div>
      
      <div className="grid gap-4 md:grid-cols-4">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
      
      <Skeleton className="h-96" />
    </div>
  );
}
