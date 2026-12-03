/**
 * Right of Refusal Events — Collection CRUD
 *
 * LSST art. 12–31: right of a worker to refuse dangerous work
 *
 * GET  /api/cnesst/right-of-refusal — list events for the org
 * POST /api/cnesst/right-of-refusal — record a new refusal (steward+)
 */
import { crudRoutes } from '@/lib/api/crud-factory';
import { rightOfRefusalEvents } from '@/db/schema';
import { beforeMemberRecordCreate, memberRecordReadable } from '@/lib/cnesst/member-record-authority';

export const dynamic = 'force-dynamic';

const { GET, POST } = crudRoutes({
  table: rightOfRefusalEvents,
  pk: 'id',
  tags: ['CNESST', 'Right of Refusal'],
  orgScoped: true,
  readRole: 'steward',
  writeRole: 'steward',
  // A steward role is the floor, not the authority: a record is listed only to the person who recorded it and the member it concerns
  // (lib/cnesst/member-record-authority.ts). Rows written before created_by existed name no holder and are listed to nobody.
  rowReadAuthority: memberRecordReadable,
  // The member named in the body must be a live member of this organization; the record carries their roster name, not a body name.
  beforeCreate: beforeMemberRecordCreate,
  // The refusal as reported. The inspector's decision, outcome, corrective actions, reprisal complaint, documents and the uuid
  // links (workplace, incident, filing) are not create fields. memberId must name a live member of the organization;
  // memberName is taken from the roster.
  writableFields: [
    'memberId', 'jobTitle', 'refusalDate', 'workplaceName', 'locationDescription', 'taskRefused',
    'dangerDescription', 'supervisorNotifiedAt', 'supervisorName', 'hsRepNotifiedAt', 'hsRepName', 'cneesstInspectorCalledAt',
    'cneesstInspectorName',
  ],
});
export { GET, POST };
