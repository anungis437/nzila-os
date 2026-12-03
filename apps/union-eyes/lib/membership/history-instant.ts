import { z } from 'zod'

/** PostgreSQL timestamps retain microseconds; JavaScript Date retains only milliseconds. */
export const HistoryInstantSchema = z
  .string()
  .datetime({ offset: true })
  .refine((value) => {
    const fraction = value.match(/\.(\d+)/)?.[1]
    return !fraction || fraction.length <= 6
  }, 'History dates support at most six fractional digits')

/** Normalize the offset without rounding away the original fractional second. */
export function canonicalHistoryInstant(value: Date | string): string | null {
  const raw =
    value instanceof Date ? (Number.isFinite(value.getTime()) ? value.toISOString() : null) : value
  if (raw === null || !HistoryInstantSchema.safeParse(raw).success) return null
  const date = new Date(raw)
  if (!Number.isFinite(date.getTime())) return null
  const fraction = raw.match(/\.(\d+)/)?.[1] ?? ''
  return `${date.toISOString().slice(0, 19)}.${fraction.padEnd(6, '0')}Z`
}
