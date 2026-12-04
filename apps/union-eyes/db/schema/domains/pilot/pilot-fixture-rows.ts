/**
 * Pilot fixture origin ledger (platform 0058, RLS cache 0046).
 *
 * One row records that the CUPE pilot bootstrap created a row (or the organization itself) from a fixture. A reset deletes exactly the rows
 * named here: a row that is not in the ledger is not fixture data, whatever it is called. The ledger holds identifiers only.
 */
import { pgTable, uuid, varchar, timestamp, unique, check, index } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { organizations } from '../../../schema-organizations'

export const PILOT_FIXTURE_RESOURCE_TYPES = ['organization', 'organization_member', 'grievance'] as const
export type PilotFixtureResourceType = (typeof PILOT_FIXTURE_RESOURCE_TYPES)[number]

export const pilotFixtureRows = pgTable(
  'pilot_fixture_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    fixtureSource: varchar('fixture_source', { length: 100 }).notNull(),
    resourceType: varchar('resource_type', { length: 40 }).$type<PilotFixtureResourceType>().notNull(),
    resourceId: uuid('resource_id').notNull(),
    seededBy: varchar('seeded_by', { length: 255 }).notNull(),
    seededAt: timestamp('seeded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('pilot_fixture_rows_resource_uq').on(table.organizationId, table.resourceType, table.resourceId),
    // Platform 0058: only fixture-created organizations, members and grievances are named, and an organization marker names itself.
    check('pilot_fixture_rows_type_check', sql`${table.resourceType} IN ('organization', 'organization_member', 'grievance')`),
    check('pilot_fixture_rows_organization_check', sql`${table.resourceType} <> 'organization' OR ${table.resourceId} = ${table.organizationId}`),
    index('pilot_fixture_rows_org_source_idx').on(table.organizationId, table.fixtureSource),
  ],
)
