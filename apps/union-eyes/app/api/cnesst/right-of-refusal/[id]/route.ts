/**
 * Right of Refusal Events — Item CRUD
 *
 * GET    /api/cnesst/right-of-refusal/:id
 * PATCH  /api/cnesst/right-of-refusal/:id
 * DELETE /api/cnesst/right-of-refusal/:id
 */
import { crudRoutes } from '@/lib/api/crud-factory';
import { rightOfRefusalEvents } from '@/db/schema';
import { memberRecordReadable, memberRecordWritable } from '@/lib/cnesst/member-record-authority';

export const dynamic = 'force-dynamic';

const { GET, PATCH, DELETE } = crudRoutes({
  table: rightOfRefusalEvents,
  pk: 'id',
  tags: ['CNESST', 'Right of Refusal'],
  orgScoped: true,
  itemRoute: true,
  retainOnDelete: true,
  readRole: 'steward',
  writeRole: 'steward',
  // Read by the person who recorded it and the member it concerns, changed only by the person who recorded it (re-checked on the row
  // locked for the write); anyone else is answered as for a record that does not exist.
  rowReadAuthority: memberRecordReadable,
  lockedAuthCheck: memberRecordWritable,
  // Notification facts and the narrative a steward completes. The member, refusal date, inspector decision, outcome and corrective
  // actions are not changed through the generic PATCH.
  writableFields: [
    'jobTitle', 'workplaceName', 'locationDescription', 'taskRefused', 'dangerDescription', 'supervisorNotifiedAt',
    'supervisorName', 'hsRepNotifiedAt', 'hsRepName', 'cneesstInspectorCalledAt', 'cneesstInspectorName', 'reprisalComplaint',
    'reprisalDetails',
  ],
});
export { GET, PATCH, DELETE };
