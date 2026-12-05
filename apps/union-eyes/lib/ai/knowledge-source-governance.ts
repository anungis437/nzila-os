/**
 * Knowledge source governance (SRC-03). A knowledge-base source is retrievable only while it carries its licence, its
 * approved purpose and its attribution, and never once revoked; nothing about a source is presumed.
 */
import { sql, type SQL } from 'drizzle-orm'
import { knowledgeBase } from '@/db/schema'

/** The organization's own internal knowledge (e.g. an anonymized exit-interview contribution it published itself). */
export const ORGANIZATION_INTERNAL_KNOWLEDGE = {
  licence: 'organization-internal',
  approvedPurpose: 'member and officer knowledge transfer within the organization',
  attribution: 'Contributed within the organization (anonymized)',
} as const

/** The retrieval predicate every reader of knowledge_base applies. */
export const governedSourceCondition = (): SQL =>
  sql`(${knowledgeBase.licence} IS NOT NULL AND ${knowledgeBase.approvedPurpose} IS NOT NULL AND ${knowledgeBase.attribution} IS NOT NULL AND ${knowledgeBase.revokedAt} IS NULL)`
