/**
 * CNESST Filings — Collection CRUD
 *
 * GET  /api/cnesst/filings — list CNESST filings for the org
 * POST /api/cnesst/filings — create a new filing (steward+)
 */
import { crudRoutes } from '@/lib/api/crud-factory';
import { cneesstFilings } from '@/db/schema';
import { beforeFilingCreate, memberRecordReadable } from '@/lib/cnesst/member-record-authority';

export const dynamic = 'force-dynamic';

const { GET, POST } = crudRoutes({
  table: cneesstFilings,
  pk: 'id',
  tags: ['CNESST'],
  orgScoped: true,
  ownerColumn: 'memberId',
  // The collection is a steward read: the owner scope applies below that floor, as the item route does, so staff see the organization's filings.
  staffReadsAll: true,
  // A steward files on behalf of the member the filing concerns, so staff name the member on create; the member column is otherwise server-owned.
  staffMayNameOwner: true,
  readRole: 'steward',
  writeRole: 'steward',
  // A steward role is the floor, not the authority: a filing is listed only to the person who opened it, the union representative it
  // names and the member it concerns (lib/cnesst/member-record-authority.ts). No filing links to a case the kernel could decide on.
  rowReadAuthority: memberRecordReadable,
  // The member named in the body must be a live member of this organization.
  beforeCreate: beforeFilingCreate,
  // What a steward states when opening a filing for a member. Status, CNESST/TAT numbers, filed/acknowledged/decision dates, outcome,
  // compensation, the union representative and links to other records are not a create field.
  writableFields: [
    'memberId', 'filingType', 'title', 'description', 'descriptionFr', 'relief', 'reliefFr', 'legalBasis', 'filingDeadline',
    'internalCaseNumber',
  ],
});
export { GET, POST };
