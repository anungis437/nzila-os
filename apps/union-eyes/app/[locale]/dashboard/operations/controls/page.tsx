import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/api-auth-guard'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { requireOperationalAdministrator } from '@/lib/operations/control-authority'
import { OperationalControlError } from '@/lib/operations/control-contract'
import { OperationalControls } from '@/components/operations/operational-controls'
export const dynamic = 'force-dynamic'
export default async function OperationalControlsPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const actor = await requireUser()
  try {
    await withRLSContext({ organizationId: actor.organizationId, userId: actor.userId }, (tx) =>
      requireOperationalAdministrator(tx, actor),
    )
  } catch (error) {
    if (error instanceof OperationalControlError && error.code === 'forbidden')
      redirect(`/${locale}/dashboard`)
    throw error
  }
  return <OperationalControls />
}
