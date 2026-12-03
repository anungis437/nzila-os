/**
 * Pay Equity Exercises — Item CRUD
 *
 * GET    /api/cnesst/pay-equity/:id
 * PATCH  /api/cnesst/pay-equity/:id
 * DELETE /api/cnesst/pay-equity/:id
 *
 * The status moves only through POST /api/cnesst/pay-equity/:id/transition.
 */
import { crudRoutes } from '@/lib/api/crud-factory';
import { payEquityExercises } from '@/db/schema';

export const dynamic = 'force-dynamic';

const { GET, PATCH, DELETE } = crudRoutes({
  table: payEquityExercises,
  pk: 'id',
  tags: ['CNESST', 'Pay Equity'],
  orgScoped: true,
  itemRoute: true,
  readRole: 'steward',
  writeRole: 'officer',
  // The exercise's committee members and job-class facts. The status and every fact a lifecycle step records (committee formation,
  // adjustment total, posting date and contest deadline, payment date, maintenance dates) change only through
  // POST /api/cnesst/pay-equity/:id/transition (lib/pay-equity/pay-equity-lifecycle.ts); the CNESST declaration and documents are not set here.
  writableFields: [
    'exerciseType', 'workerMembers', 'employerMembers', 'maleJobClasses', 'femaleJobClasses', 'mixedJobClasses', 'evaluationMethod', 'notes',
  ],
});
export { GET, PATCH, DELETE };
