import { describe, expect, it } from 'vitest'
import { canonicalHistoryInstant } from './history-instant'

describe('lossless member history instants', () => {
  it('keeps microseconds while normalizing an offset across the day boundary', () => {
    expect(canonicalHistoryInstant('2026-01-01T00:15:00.123456+02:00')).toBe(
      '2025-12-31T22:15:00.123456Z',
    )
    expect(canonicalHistoryInstant('2026-01-01T00:00:00.123999Z')).not.toBe(
      canonicalHistoryInstant('2026-01-01T00:00:00.123001Z'),
    )
  })
  it('retains the precision actually present in legacy Date callers', () => {
    expect(canonicalHistoryInstant(new Date('2026-01-01T00:00:00.123Z'))).toBe(
      '2026-01-01T00:00:00.123000Z',
    )
    expect(canonicalHistoryInstant('2026-01-01T00:00:00Z')).toBe('2026-01-01T00:00:00.000000Z')
  })
  it.each([
    'not-a-date',
    '2026-02-30T00:00:00Z',
    '2026-01-01T00:00:00',
    '2026-01-01T00:00:00.1234567Z',
  ])('refuses invalid or unrepresentable history input %s', (value) => {
    expect(canonicalHistoryInstant(value)).toBeNull()
  })
  it('refuses invalid Date objects', () => {
    expect(canonicalHistoryInstant(new Date(Number.NaN))).toBeNull()
  })
})
