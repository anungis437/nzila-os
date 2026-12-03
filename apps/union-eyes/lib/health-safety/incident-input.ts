import { ApiError } from '@/lib/api/errors';
import { parseIsoInstant } from '@/lib/api/crud-write-values';

export const INCIDENT_TYPE_MAP: Record<string, string> = {
  injury: 'injury',
  near_miss: 'near_miss',
  property_damage: 'property_damage',
  equipment_failure: 'property_damage',
  chemical_spill: 'environmental',
  fire: 'fire',
  vehicle: 'vehicle',
  ergonomic: 'ergonomic',
  exposure: 'exposure',
  occupational_illness: 'occupational_illness',
  electrical: 'electrical',
  fall: 'fall',
  environmental: 'environmental',
  other: 'other',
};

export const SEVERITY_MAP: Record<string, string> = {
  near_miss: 'near_miss',
  minor: 'minor',
  moderate: 'moderate',
  major: 'serious',
  serious: 'serious',
  critical: 'critical',
  fatal: 'fatal',
};

export function resolveIncidentDate(raw: Record<string, unknown>): string {
  const incidentDate = raw.incidentDate;
  // Validate the original calendar/clock/offset before JavaScript can roll it
  // into a different day. This is the same strict parser used by CRUD writes.
  const base = typeof incidentDate === 'string' ? parseIsoInstant(incidentDate) : incidentDate instanceof Date && Number.isFinite(incidentDate.getTime()) ? new Date(incidentDate) : null;
  if (!base) throw ApiError.badRequest('A valid ISO incidentDate is required; reporting time is not the incident time');
  const incidentTime = raw.incidentTime;
  if (incidentTime !== undefined) {
    if (typeof incidentTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(incidentTime)) {
      throw ApiError.badRequest('Invalid incidentTime');
    }
    // A canonical instant already names its time. An alias must not replace
    // that time, seconds or offset. The legacy day+HH:mm form uses the same
    // UTC interpretation as the canonical CRUD calendar-day parser; it never
    // depends on the application server's local timezone.
    const day = typeof incidentDate === 'string' ? incidentDate.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw ApiError.badRequest('incidentTime conflicts with a canonical incidentDate instant; send one ISO date-time');
    const combined = parseIsoInstant(`${day}T${incidentTime}:00Z`);
    if (!combined) throw ApiError.badRequest('Invalid incident date and time');
    return combined.toISOString();
  }
  return base.toISOString();
}

/**
 * Convert the documented incident form aliases before strict CRUD validation.
 * Unknown/privileged fields remain in the payload and are refused by the
 * generic factory instead of silently disappearing or being mass-assigned.
 */
export function preprocessIncidentCreateBody(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const raw = { ...(body as Record<string, unknown>) };
  const aliases: Record<string, string> = {
    location: 'locationDescription',
    department: 'departmentName',
    rootCause: 'rootCauseAnalysis',
    correctiveActions: 'correctiveActionsSummary',
    reportedBy: 'reportedByName',
  };
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (!(alias in raw)) continue;
    if (canonical in raw) throw ApiError.badRequest(`Conflicting fields: ${alias} and ${canonical}`);
    raw[canonical] = raw[alias];
    delete raw[alias];
  }
  // Form choices must be canonical before the CRUD column-enum validator runs.
  // Unknown values remain intact so validation refuses them, including prototype keys.
  for (const [field, mapping] of [['incidentType', INCIDENT_TYPE_MAP], ['severity', SEVERITY_MAP]] as const) {
    const value = raw[field];
    if (typeof value === 'string' && Object.hasOwn(mapping, value)) raw[field] = mapping[value];
  }
  if ('incidentTime' in raw) {
    if (!('incidentDate' in raw)) throw ApiError.badRequest('incidentTime requires incidentDate');
    raw.incidentDate = resolveIncidentDate(raw);
    delete raw.incidentTime;
  }
  return raw;
}

export function buildIncidentCreateValues(values: Record<string, unknown>): Record<string, unknown> {
  const raw = values;
  const incidentType = typeof raw.incidentType === 'string' ? raw.incidentType : undefined;
  const severity = typeof raw.severity === 'string' ? raw.severity : undefined;
  const nowIso = new Date().toISOString();
  const resolvedType = incidentType && Object.hasOwn(INCIDENT_TYPE_MAP, incidentType) ? INCIDENT_TYPE_MAP[incidentType] : undefined;
  const resolvedSeverity = severity && Object.hasOwn(SEVERITY_MAP, severity) ? SEVERITY_MAP[severity] : undefined;
  if (!resolvedType) throw ApiError.badRequest('A valid incidentType is required');
  if (!resolvedSeverity) throw ApiError.badRequest('A valid incident severity is required');
  const incidentDate = new Date(resolveIncidentDate(raw));
  for (const field of ['isAnonymous', 'witnessesPresent']) {
    if (raw[field] !== undefined && typeof raw[field] !== 'boolean') throw ApiError.badRequest(`${field} must be a boolean`);
  }
  for (const field of ['locationDescription', 'location', 'description', 'departmentName', 'department', 'rootCauseAnalysis', 'rootCause', 'correctiveActionsSummary', 'correctiveActions', 'reportedByName', 'workplaceName', 'whatHappened', 'witnessStatements', 'injuredPersonName', 'bodyPartAffected', 'injuryNature', 'treatmentProvided', 'immediateActionsToken']) {
    if (raw[field] !== undefined && raw[field] !== null && typeof raw[field] !== 'string') throw ApiError.badRequest(`${field} must be text`);
  }
  if (raw.witnessNames !== undefined && raw.witnessNames !== null && (!Array.isArray(raw.witnessNames) || raw.witnessNames.some(value => typeof value !== 'string'))) throw ApiError.badRequest('witnessNames must be an array of text');
  const locationDescription = String(raw.locationDescription ?? raw.location ?? '').trim();
  const description = String(raw.description ?? '').trim();

  // Required, safety-relevant narrative fields must not be silently
  // normalized into a blank-but-"valid" record — reject instead.
  if (!locationDescription || !description) {
    throw ApiError.badRequest(
      'locationDescription (location) and description are required to submit an incident report',
    );
  }

  // The incident number is not set here: the server issues it from the organization's own sequence (see beforeCreate).
  return {
    incidentType: resolvedType,
    severity: resolvedSeverity,
    incidentDate,
    reportedDate: new Date(nowIso),
    locationDescription,
    workplaceName: raw.workplaceName,
    isAnonymous: raw.isAnonymous === true,
    reportedByName: raw.isAnonymous === true ? undefined : raw.reportedByName,
    departmentName: raw.departmentName ?? raw.department,
    description,
    whatHappened: raw.whatHappened,
    rootCauseAnalysis: raw.rootCauseAnalysis ?? raw.rootCause,
    immediateActionsToken: raw.immediateActionsToken ?? raw.correctiveActions,
    correctiveActionsSummary: raw.correctiveActionsSummary ?? raw.correctiveActions,
    correctiveActionsRequired: Boolean(raw.correctiveActionsSummary ?? raw.correctiveActions),
    organizationId: raw.organizationId,
    createdBy: raw.createdBy,
    injuredPersonName: raw.injuredPersonName,
    bodyPartAffected: raw.bodyPartAffected,
    injuryNature: raw.injuryNature,
    treatmentProvided: raw.treatmentProvided,
    witnessesPresent: raw.witnessesPresent,
    witnessNames: raw.witnessNames,
    witnessStatements: raw.witnessStatements,
  };
}

