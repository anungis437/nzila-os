/**
 * A case as the claims list shows it, read from what GET /api/cases lists (lib/cases/case-list.ts).
 *
 * The route's answer is the rows of a case the caller may read in full and, for a caller who triages, the rows of the unassigned queue, which carry no member and no assignee by design.
 * A column the database can leave empty is null here, and a screen shows it as nothing: no member name, assignee or date is made up for it, and a row without the columns the database
 * never leaves empty is an error the screen reports, not a row to complete.
 */
import { asRecord, optionalDate, optionalString, requiredDate, requiredString } from '@/lib/client/row-fields';

export interface ClaimRow {
  claimId: string;
  claimNumber: string | null;
  /** The member the case is from, named by the route; null in the triage queue, which shows no member. */
  memberName: string | null;
  claimType: string | null;
  status: string;
  priority: string;
  resolutionOutcome?: string | null;
  formalGrievanceId?: string | null;
  formalGrievanceStatus?: string | null;
  formalResolvedAt?: Date | null;
  incidentDate: Date | null;
  createdAt: Date;
  /** Somebody holds the case. */
  assigned: boolean;
  /** The assignee's name; null when the case is unassigned, or when its assignee is no longer a member of the organization. */
  assignedToName: string | null;
  /** The row comes from the triage queue: metadata only. */
  triageOnly: boolean;
  /** Filed anonymously and the reader is not one of the people who see who filed it (lib/cases/claim-identity.ts). */
  memberWithheld: boolean;
}

export function readClaimRow(value: unknown): ClaimRow {
  const row = asRecord(value, 'case');
  const memberName = optionalString(row, 'memberName');
  const triageOnly = row.triageOnly === true;
  return {
    claimId: requiredString(row, 'claimId'),
    claimNumber: optionalString(row, 'claimNumber'),
    memberName,
    claimType: optionalString(row, 'claimType'),
    status: requiredString(row, 'status'),
    priority: requiredString(row, 'priority'),
    resolutionOutcome: triageOnly ? null : optionalString(row, 'resolutionOutcome'),
    formalGrievanceId: triageOnly || row.resolutionOutcome !== 'escalated_to_grievance' ? null : optionalString(row, 'formalGrievanceId'),
    formalGrievanceStatus: triageOnly || row.resolutionOutcome !== 'escalated_to_grievance' ? null : optionalString(row, 'formalGrievanceStatus'),
    formalResolvedAt: triageOnly || row.resolutionOutcome !== 'escalated_to_grievance' ? null : optionalDate(row, 'formalResolvedAt'),
    incidentDate: optionalDate(row, 'incidentDate'),
    createdAt: requiredDate(row, 'createdAt'),
    assigned: optionalString(row, 'assignedTo') !== null,
    assignedToName: optionalString(row, 'assignedToName'),
    triageOnly,
    // The list route nulls the name of an anonymous filer for readers who may not identify them (lib/cases/claim-identity.ts).
    memberWithheld: !triageOnly && row.isAnonymous === true && memberName === null,
  };
}
