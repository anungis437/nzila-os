import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { VOTING_SESSION_TITLE_MAX_LENGTH, votingSessionTitleSchema } from './session-input'

describe('current voting session title writer contract', () => {
  it('accepts the exact current PostgreSQL bound and rejects one character more before persistence', () => {
    expect(votingSessionTitleSchema.safeParse('A'.repeat(255)).success).toBe(true)
    const result = z.object({ title: votingSessionTitleSchema }).safeParse({ title: 'A'.repeat(256) })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['title'], message: 'Title must be at most 255 characters' }),
    ]))
  })
  it('counts supplementary-plane Unicode as PostgreSQL characters and preserves the submitted title', () => {
    const title = '🗳'.repeat(255)
    expect(votingSessionTitleSchema.parse(title)).toBe(title)
    expect(votingSessionTitleSchema.safeParse(title + 'é').success).toBe(false)
  })
  it('handles multilingual composed and combining characters consistently with the database character count', () => {
    expect(votingSessionTitleSchema.parse('é'.repeat(255))).toHaveLength(255)
    expect(votingSessionTitleSchema.safeParse('e\u0301'.repeat(128)).success).toBe(false)
    expect(votingSessionTitleSchema.safeParse('e\u0301'.repeat(127) + 'e').success).toBe(true)
  })
  it('requires a title on create and allows omitted, but never overlong, patch titles', () => {
    expect(votingSessionTitleSchema.safeParse('').success).toBe(false)
    const patch = z.object({ title: votingSessionTitleSchema.optional() })
    expect(patch.safeParse({}).success).toBe(true)
    expect(patch.safeParse({ title: 'A'.repeat(256) }).success).toBe(false)
  })
  it('binds the shared upper bound to the uniquely selected current Django model declaration', () => {
    const plan = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8'))
    const models = plan.currentModels.models.filter((model: { table: string }) => model.table === 'voting_sessions')
    expect(models).toHaveLength(1)
    expect(models[0].source).toBe('apps/union-eyes/backend/unions/models.py')
    expect(models[0].columns.filter((column: { name: string }) => column.name === 'title'))
      .toEqual([expect.objectContaining({ type: `varchar(${VOTING_SESSION_TITLE_MAX_LENGTH})`, notNull: true })])
  })
})
