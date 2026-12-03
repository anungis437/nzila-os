/**
 * CNESST Filings — Item CRUD
 *
 * GET    /api/cnesst/filings/:id — get a single filing
 * PATCH  /api/cnesst/filings/:id — update a filing
 * DELETE /api/cnesst/filings/:id — delete a filing
 */
import { crudRoutes } from '@/lib/api/crud-factory';
import { cneesstFilings } from '@/db/schema';
import { memberRecordReadable, memberRecordWritable } from '@/lib/cnesst/member-record-authority';

export const dynamic = 'force-dynamic';

const { GET, PATCH, DELETE } = crudRoutes({
  table: cneesstFilings,
  pk: 'id',
  tags: ['CNESST'],
  orgScoped: true,
  itemRoute: true,
  readRole: 'steward',
  writeRole: 'steward',
  // Read by the person who opened the filing, the union representative it names and the member it concerns; changed only by the first
  // two, re-checked on the row locked for the write. Anyone else is answered as for a filing that does not exist.
  rowReadAuthority: memberRecordReadable,
  lockedAuthCheck: memberRecordWritable,
  // The narrative and reference numbers a steward corrects. The member, type, status, lifecycle dates, outcome and compensation
  // are not changed through the generic PATCH.
  writableFields: [
    'title', 'description', 'descriptionFr', 'relief', 'reliefFr', 'legalBasis', 'filingDeadline', 'internalCaseNumber',
    'cneesstFileNumber', 'tatAppealNumber',
  ],
});
export { GET, PATCH, DELETE };
