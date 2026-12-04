export const dynamic = 'force-dynamic';

import { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { requireUser } from '@/lib/api-auth-guard';
import { ClaimsConsole } from '@/components/claims/claims-console';
import { caseSurfaceForRoles } from '@/lib/cases/case-role-access';

type PageProps = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'claimsPage' });
  return {
    title: t('metaTitle'),
    description: t('metaDescription'),
  };
}

export default async function ClaimsPage() {
  let user;
  try {
    user = await requireUser();
  } catch {
    redirect('/login');
  }

  const view = caseSurfaceForRoles(user.roles);
  if (!view) redirect('/dashboard');
  return <ClaimsConsole view={view} />;
}
