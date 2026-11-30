import { describe, it, expect } from 'vitest';
import {
  buildIncidentCreateValues,
  resolveIncidentDate,
  INCIDENT_TYPE_MAP,
  SEVERITY_MAP,
} from '../route';

describe('health-safety/incidents route helpers', () => {
  describe('resolveIncidentDate', () => {
    it('combines a strict calendar day and time alias using the canonical UTC day convention', () => {
      expect(resolveIncidentDate({ incidentDate: '2026-03-15', incidentTime: '14:30' })).toBe('2026-03-15T14:30:00.000Z');
      expect(resolveIncidentDate({ incidentDate: '2024-02-29', incidentTime: '00:00' })).toBe('2024-02-29T00:00:00.000Z');
      expect(resolveIncidentDate({ incidentDate: ' 2024-02-29 ', incidentTime: '23:59' })).toBe('2024-02-29T23:59:00.000Z');
    });

    it('preserves a canonical instant and refuses a second clock instead of silently overriding it', () => {
      expect(resolveIncidentDate({ incidentDate: '2026-03-15T14:30:12.123-04:00' })).toBe('2026-03-15T18:30:12.123Z');
      const date = new Date('2026-03-15T14:30:12.123Z');
      expect(resolveIncidentDate({ incidentDate: date })).toBe(date.toISOString());
      for (const incidentDate of ['2026-03-15T00:00:00Z', '2026-03-15T14:30:12.123-04:00', date]) expect(() => resolveIncidentDate({incidentDate, incidentTime:'14:30'})).toThrow('conflicts');
      expect(date.toISOString()).toBe('2026-03-15T14:30:12.123Z');
    });

    it('rejects missing or invalid incident dates instead of inventing an incident time', () => {
      expect(() => resolveIncidentDate({})).toThrow();
      expect(() => resolveIncidentDate({ incidentDate: 'not-a-date' })).toThrow();
      expect(() => resolveIncidentDate({ incidentDate: '2026-03-15T00:00:00.000Z', incidentTime: '25:99' })).toThrow();
    });
  });

  describe('buildIncidentCreateValues', () => {
    it('maps every known client incidentType to a valid incidentType enum value', () => {
      for (const [incidentType, expected] of Object.entries(INCIDENT_TYPE_MAP)) {
        const result = buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType, severity: 'minor', location: 'Site A', description: 'desc' });
        expect(result.incidentType).toBe(expected);
      }
    });

    it('maps every known client severity to a valid severity enum value', () => {
      for (const [severity, expected] of Object.entries(SEVERITY_MAP)) {
        const result = buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType: 'other', severity, location: 'Site A', description: 'desc' });
        expect(result.severity).toBe(expected);
      }
    });

    it('rejects unrecognized incident types and severities rather than silently downgrading them', () => {
      expect(() => buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType: 'unknown', severity: 'minor', location: 'Site A', description: 'desc' })).toThrow();
      expect(() => buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType: 'other', severity: 'unknown', location: 'Site A', description: 'desc' })).toThrow();
    });

    it('maps location/description to schema column names', () => {
      const result = buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z',
        incidentType: 'injury',
        severity: 'minor',
        location: 'Loading dock',
        department: 'Warehouse',
        description: 'Worker slipped on wet floor',
      });
      expect(result.locationDescription).toBe('Loading dock');
      expect(result.departmentName).toBe('Warehouse');
      expect(result.description).toBe('Worker slipped on wet floor');
    });

    // DEF-0B8-HS-RECORD-NUMBERS-CALLER-SUPPLIED-AND-UNIQUE-ACROSS-ORGANIZATIONS: the number is issued by the route from the
    // organization's own sequence (lib/records/organization-record-number.ts), never by the builder and never from the body.
    it('never carries an incident number, whether or not the caller sent one', () => {
      expect(buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType: 'injury', severity: 'minor', location: 'Site A', description: 'desc' })).not.toHaveProperty('incidentNumber');
      const result = buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType: 'injury', severity: 'minor', location: 'Site A', description: 'desc', incidentNumber: 'INC-2020-000001' });
      expect(result).not.toHaveProperty('incidentNumber');
      expect(JSON.stringify(result)).not.toContain('INC-2020-000001');
    });

    it('suppresses reporter identity fields in metadata when isAnonymous is true', () => {
      const result = buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z',
        incidentType: 'injury',
        severity: 'minor',
        location: 'Site A',
        description: 'desc',
        isAnonymous: true,
        reportedBy: 'Jane Doe',
        reporterContact: 'jane@example.com',
      });
      expect(result.reportedByName).toBeUndefined();
      expect(result.metadata).toBeUndefined();
    });

    it('preserves organizationId and createdBy passed through by the crud factory', () => {
      const result = buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z',
        incidentType: 'injury',
        severity: 'minor',
        location: 'Site A',
        description: 'desc',
        organizationId: 'org-123',
        createdBy: 'user-456',
      });
      expect(result.organizationId).toBe('org-123');
      expect(result.createdBy).toBe('user-456');
    });

    it('rejects a submission with no location and no description at all', () => {
      expect(() => buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType: 'injury', severity: 'minor' })).toThrow();
    });

    it('rejects a submission with a whitespace-only location', () => {
      expect(() => buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType: 'injury', severity: 'minor', location: '   ', description: 'A real description' })).toThrow();
    });

    it('rejects a submission with a whitespace-only description', () => {
      expect(() => buildIncidentCreateValues({ incidentDate: '2026-03-15T10:00:00.000Z', incidentType: 'injury', severity: 'minor', location: 'Site A', description: '   ' })).toThrow();
    });
  });
});
