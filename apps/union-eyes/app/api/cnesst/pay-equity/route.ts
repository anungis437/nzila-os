/**
 * Pay Equity Exercises — Collection CRUD
 *
 * Loi sur l'équité salariale: initial and maintenance exercises
 *
 * GET  /api/cnesst/pay-equity — list exercises for the org
 * POST /api/cnesst/pay-equity — create a new exercise (officer+); it starts at not_started
 */
import { crudRoutes } from '@/lib/api/crud-factory';
import { payEquityExercises } from '@/db/schema';

export const dynamic = 'force-dynamic';

const { GET, POST } = crudRoutes({
  table: payEquityExercises,
  pk: 'id',
  tags: ['CNESST', 'Pay Equity'],
  orgScoped: true,
  readRole: 'steward',
  writeRole: 'officer',
  // The exercise's committee members and job-class facts. The status and every fact a lifecycle step records (committee formation,
  // adjustment total, posting date and contest deadline, payment date, maintenance dates) change only through
  // POST /api/cnesst/pay-equity/:id/transition (lib/pay-equity/pay-equity-lifecycle.ts); the CNESST declaration and documents are not set here.
  writableFields: [
    'exerciseType', 'workerMembers', 'employerMembers', 'maleJobClasses', 'femaleJobClasses', 'mixedJobClasses', 'evaluationMethod', 'notes',
  ],
});
export { GET, POST };
