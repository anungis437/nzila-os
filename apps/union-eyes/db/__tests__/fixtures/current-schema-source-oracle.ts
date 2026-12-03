/** Selected-source metadata proof. This module cannot certify legacy writers or clear raw findings. */
import { isDeepStrictEqual } from 'node:util';
export interface CensusObject { kind: string; id: string; definition: unknown }
export interface RawFinding { kind: string; table: string; column?: string; detail: string; data?: Record<string, unknown> }
export interface RawIdentity { rawFindingOrdinal: number; raw: RawFinding }
export type Facet = 'presence-and-types' | 'constraints-indexes-enums' | 'nullability-and-defaults';
const FACETS: Record<Facet, readonly string[]> = {
  'presence-and-types': ['relation', 'column', 'type'],
  'constraints-indexes-enums': ['constraint', 'index', 'enum'],
  'nullability-and-defaults': ['column', 'column_default'],
};
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => JSON.stringify(key) + ':' + stable(item)).join(',') + '}';
  return JSON.stringify(value);
}
function catalogue(rows: readonly CensusObject[]): Map<string, CensusObject> {
  const map = new Map<string, CensusObject>();
  for (const row of rows) {
    if (!row || typeof row.kind !== 'string' || !row.kind || typeof row.id !== 'string' || !row.id || !Object.hasOwn(row, 'definition')) throw Error('CENSUS_CATALOGUE_ROW_INVALID');
    const key = row.kind + ':' + row.id;
    if (map.has(key)) throw Error('CENSUS_CATALOGUE_DUPLICATE:' + key);
    map.set(key, row);
  }
  return map;
}
/** Expected rows must be obtained by the fixture's closed published-source loader, never from the validation target. */
export function selectedSourceFacetDifferences(expected: readonly CensusObject[], actual: readonly CensusObject[], facet: Facet) {
  if (!Object.hasOwn(FACETS, facet)) throw Error('CENSUS_FACET_UNKNOWN');
  const wanted = new Set(FACETS[facet]), source = catalogue(expected), target = catalogue(actual);
  const selected = [...source].filter(([, row]) => wanted.has(row.kind));
  if (!selected.length || !selected.some(([, row]) => row.kind === FACETS[facet][0])) throw Error('CENSUS_SOURCE_FACET_EMPTY:' + facet);
  const missing: string[] = [], changed: string[] = [], extra: string[] = [];
  for (const [key, row] of selected) {
    if (!target.has(key)) missing.push(key);
    else if (!isDeepStrictEqual(row.definition, target.get(key)!.definition)) changed.push(key);
  }
  for (const [key, row] of target) if (wanted.has(row.kind) && !source.has(key)) extra.push(key);
  return { missing: missing.sort(), changed: changed.sort(), extra: extra.sort() };
}
/** Exact identity accounting, not an allowed-finding ceiling. Every raw row remains unresolved here. */
export function accountCurrentRawFindings(original: readonly RawIdentity[], current: readonly RawFinding[], accountedOrdinals: readonly number[]) {
  const byKey = new Map<string, RawIdentity>(), ordinals = new Set<number>();
  for (const row of original) {
    if (!Number.isSafeInteger(row.rawFindingOrdinal) || row.rawFindingOrdinal < 1 || ordinals.has(row.rawFindingOrdinal)) throw Error('CENSUS_ORIGINAL_ID_DUPLICATED_OR_INVALID');
    ordinals.add(row.rawFindingOrdinal);
    const key = stable(row.raw);
    if (byKey.has(key)) throw Error('CENSUS_ORIGINAL_FINDING_DUPLICATED');
    byKey.set(key, row);
  }
  const accounted = new Set(accountedOrdinals);
  if (accounted.size !== accountedOrdinals.length || accounted.size !== ordinals.size || [...accounted].some(id => !ordinals.has(id))) throw Error('CENSUS_ACCOUNTING_MUST_COVER_EXACT_ORIGINAL_IDS');
  const seen = new Set<string>(), observed: { originalId: number; raw: RawFinding; status: 'UNRESOLVED_LEGACY_DECLARATION_DISCREPANCY' }[] = [], unexpected: RawFinding[] = [];
  for (const finding of current) {
    const key = stable(finding);
    if (seen.has(key)) throw Error('CENSUS_CURRENT_FINDING_DUPLICATED');
    seen.add(key);
    const known = byKey.get(key);
    if (!known) unexpected.push(finding);
    else observed.push({ originalId: known.rawFindingOrdinal, raw: finding, status: 'UNRESOLVED_LEGACY_DECLARATION_DISCREPANCY' });
  }
  return { observed, unexpected, notReobserved: original.filter(row => !seen.has(stable(row.raw))).map(row => ({ originalId: row.rawFindingOrdinal, status: 'NOT_REOBSERVED_NOT_AUTOMATICALLY_REMEDIATED' as const })), compatibilityProven: false as const };
}
