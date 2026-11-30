export const dynamic = 'force-dynamic';

import { requireUser, getUserRole, normalizeRole, ROLE_HIERARCHY } from '@/lib/api-auth-guard';
import { redirect } from 'next/navigation';
import { caseSurfaceForRoles } from '@/lib/cases/case-role-access';
import { NewClaimForm } from '@/components/claims/new-claim-form';

/**
 * /dashboard/claims/new — case intake.
 *
 * Members file and return to My Cases; the staff intake queue is not part of the member journey.
 * Voice transcription mirrors the API's steward-and-above requirement so members never see a
 * control that cannot work for them.
 */
export default async function NewClaimPage() {
  const user = await requireUser();
  const surface = caseSurfaceForRoles(user.roles);
  if (!surface) redirect('/dashboard');
  const role = await getUserRole(user.userId, user.organizationId);
  const isMember = surface === 'member';

  return (
    <NewClaimForm
      canUseVoice={role !== null && ROLE_HIERARCHY[normalizeRole(role)] >= ROLE_HIERARCHY.steward}
      landOnSubmittedCase={isMember}
      returnPath={isMember ? '/dashboard/claims' : '/dashboard/inbox?type=intake'}
    />
  );
}
