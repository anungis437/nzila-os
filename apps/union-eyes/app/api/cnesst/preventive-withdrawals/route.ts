/**
 * Preventive Withdrawals — Collection CRUD
 *
 * LSST art. 40–48: retrait préventif (pregnancy / breastfeeding / hazardous)
 *
 * GET  /api/cnesst/preventive-withdrawals — list for the org
 * POST /api/cnesst/preventive-withdrawals — record a new withdrawal (steward+)
 */
import { crudRoutes } from '@/lib/api/crud-factory';
import { preventiveWithdrawals } from '@/db/schema';
import { beforeMemberRecordCreate, memberRecordReadable } from '@/lib/cnesst/member-record-authority';

export const dynamic = 'force-dynamic';

const { GET, POST } = crudRoutes({
  table: preventiveWithdrawals,
  pk: 'id',
  tags: ['CNESST', 'Preventive Withdrawal'],
  orgScoped: true,
  readRole: 'steward',
  writeRole: 'steward',
  // A steward role is the floor, not the authority: a record is listed only to the person who recorded it and the member it concerns
  // (lib/cnesst/member-record-authority.ts). Rows written before created_by existed name no holder and are listed to nobody.
  rowReadAuthority: memberRecordReadable,
  // The member named in the body must be a live member of this organization; the record carries their roster name, not a body name.
  beforeCreate: beforeMemberRecordCreate,
  // The member's request as a steward records it. Status, employer-paid days, CNESST IRR amounts and the link to a filing are
  // not create fields. memberId must name a live member of the organization; memberName is taken from the roster.
  writableFields: [
    'memberId', 'reason', 'requestDate', 'medicalCertificateDate', 'physicianName', 'notes',
  ],
});
export { GET, POST };
