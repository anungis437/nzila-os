/**
 * Deterministic synthetic institution dataset (institution-neutral).
 *
 * One seed and one profile always produce the same dataset, byte for byte: the same organization ids, slugs, external branch codes,
 * members, cases, bargaining groups and governance terms. Nothing here touches a database; scripts/provisioning/provision-synthetic-institution.ts
 * writes what this module plans.
 *
 * The shape is a generic national structure, not any real institution:
 *   affiliated parent  →  national component  →  N branches
 * plus an unrelated second tenant that shares nothing with the first. Every identity is synthetic and every address is on the reserved
 * `.example` top-level domain (RFC 2606), so no row can name or reach a real person.
 *
 * Allocation is exact: members and cases are distributed over branches, and members over bargaining groups, with the largest-remainder
 * method, so the parts always sum to the profile's totals. External branch codes are fixed-width strings with leading zeros, kept as text.
 */
import { createHash } from 'node:crypto'

export const SYNTHETIC_PROVISIONING_SOURCE = 'provisioning/synthetic-institution/v1'
export const SYNTHETIC_EMAIL_DOMAIN = 'synthetic.example'
export const SYNTHETIC_USER_PREFIX = 'synthetic:'

export type SyntheticLanguage = 'en' | 'fr'
export type SyntheticOrganizationRole = 'affiliated_parent' | 'national_component' | 'branch' | 'unrelated_tenant'

export interface SyntheticTenantTargets {
  members: number
  cases: number
  bargainingGroups: number
  governanceTerms: number
}

export interface SyntheticProfile {
  name: string
  branches: number
  /** Members and cases of the national structure (held by its branches). */
  national: SyntheticTenantTargets
  unrelated: SyntheticTenantTargets
  /** Share of members, cases and organizations whose working language is French; the rest are English. */
  frenchShare: number
  /** Width of the external branch code; codes are zero-padded to it. */
  branchCodeWidth: number
}

/** The national qualification target. */
export const NATIONAL_PROFILE: SyntheticProfile = Object.freeze({
  name: 'national',
  branches: 22,
  national: { members: 12_500, cases: 5_000, bargainingGroups: 5, governanceTerms: 3 },
  unrelated: { members: 250, cases: 100, bargainingGroups: 1, governanceTerms: 1 },
  frenchShare: 0.3,
  branchCodeWidth: 5,
})

/** The same structure at a size the native CI job can provision in seconds: every branch, group and term, fewer members and cases. */
export const CI_PROFILE: SyntheticProfile = Object.freeze({
  name: 'ci',
  branches: 22,
  national: { members: 440, cases: 176, bargainingGroups: 5, governanceTerms: 3 },
  unrelated: { members: 20, cases: 8, bargainingGroups: 1, governanceTerms: 1 },
  frenchShare: 0.3,
  branchCodeWidth: 5,
})

export const SYNTHETIC_PROFILES: Readonly<Record<string, SyntheticProfile>> = Object.freeze({ national: NATIONAL_PROFILE, ci: CI_PROFILE })

export interface SyntheticOrganization {
  id: string
  role: SyntheticOrganizationRole
  /** Index in the provisioning order; a parent always precedes its children. */
  order: number
  name: string
  slug: string
  organizationType: 'union' | 'region' | 'local'
  parentId: string | null
  hierarchyPath: string[]
  hierarchyLevel: number
  /** External code the national structure assigns the organization (branches only). Text, never a number: leading zeros are part of it. */
  externalCode: string | null
  language: SyntheticLanguage
  provinceTerritory: string
}

export interface SyntheticMember {
  id: string
  organizationId: string
  userId: string
  name: string
  email: string
  role: 'member' | 'steward'
  membershipNumber: string
  language: SyntheticLanguage
  bargainingGroupId: string
  /**
   * The member's identifier in a synthetic external registry, with leading zeros. Not written yet: the external-identifier columns on
   * organization_members belong to another change, and the writer persists this only once they exist.
   */
  externalMember: { source: string; id: string }
}

export interface SyntheticCase {
  id: string
  organizationId: string
  number: string
  type: 'contract' | 'discipline' | 'harassment' | 'seniority' | 'safety' | 'other'
  status: 'filed' | 'acknowledged' | 'investigating' | 'settled'
  priority: 'low' | 'medium' | 'high' | 'urgent'
  title: string
  description: string
  grievantMemberId: string
  filedOn: string
  language: SyntheticLanguage
}

export interface SyntheticEmployer {
  id: string
  organizationId: string
  name: string
  employerType: 'public' | 'federal' | 'crown_corporation'
}

export interface SyntheticBargainingGroup {
  id: string
  organizationId: string
  employerId: string
  code: string
  name: string
  unitType: 'full_time' | 'mixed' | 'professional'
  memberCount: number
}

export interface SyntheticOffice {
  code: string
  titleEn: string
  titleFr: string
  seats: number
  /** Offices are defined vacant: appointing or electing a holder is a governance act, not provisioning. */
  holderUserIds: string[]
}

export interface SyntheticGovernanceTerm {
  id: string
  organizationId: string
  number: number
  name: string
  status: 'concluded' | 'active' | 'scheduled'
  startsOn: string
  endsOn: string
  termLengthMonths: number
  offices: SyntheticOffice[]
}

export interface SyntheticTenant {
  key: 'national' | 'unrelated'
  /** The organization the tenant's bargaining groups and governance terms belong to. */
  governingOrganizationId: string
  organizations: SyntheticOrganization[]
  members: SyntheticMember[]
  cases: SyntheticCase[]
  employers: SyntheticEmployer[]
  bargainingGroups: SyntheticBargainingGroup[]
  governanceTerms: SyntheticGovernanceTerm[]
}

export interface SyntheticDataset {
  source: typeof SYNTHETIC_PROVISIONING_SOURCE
  seed: string
  profile: SyntheticProfile
  /** Short tag derived from seed and profile; it prefixes every slug, user id and case number. */
  tag: string
  tenants: [SyntheticTenant, SyntheticTenant]
}

// ── Deterministic primitives ─────────────────────────────────────────────────

const sha256 = (value: string) => createHash('sha256').update(value).digest()

/** A UUID (version 5 layout, SHA-256 based) derived from the dataset tag and a key: the same key always yields the same id. */
export function syntheticUuid(tag: string, key: string): string {
  const bytes = Buffer.from(sha256(`${SYNTHETIC_PROVISIONING_SOURCE}|${tag}|${key}`).subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** mulberry32, seeded from SHA-256: small, fast and identical on every platform. */
export function seededRandom(seed: string): () => number {
  let state = sha256(seed).readUInt32BE(0)
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T,>(random: () => number, values: readonly T[]): T => values[Math.floor(random() * values.length)]

/**
 * Splits `total` into integer parts proportional to `weights` (largest remainder). The parts always sum to `total`; with `minimum`, every
 * part gets at least that much first (the total must cover it).
 */
export function allocateExactly(total: number, weights: readonly number[], minimum = 0): number[] {
  if (!Number.isInteger(total) || total < 0) throw new RangeError('total must be a non-negative integer')
  if (!weights.length) throw new RangeError('at least one weight is required')
  if (weights.some((w) => !(w > 0) || !Number.isFinite(w))) throw new RangeError('weights must be positive and finite')
  if (minimum * weights.length > total) throw new RangeError('total cannot cover the minimum of every part')
  const rest = total - minimum * weights.length
  const sum = weights.reduce((a, b) => a + b, 0)
  const exact = weights.map((w) => (rest * w) / sum)
  const parts = exact.map((v) => Math.floor(v))
  let remaining = rest - parts.reduce((a, b) => a + b, 0)
  const order = exact.map((v, i) => ({ i, r: v - Math.floor(v) })).sort((a, b) => b.r - a.r || a.i - b.i)
  for (let k = 0; remaining > 0; k++, remaining--) parts[order[k % order.length].i]++
  return parts.map((p) => p + minimum)
}

// ── Synthetic vocabulary (generic, bilingual, not drawn from any institution) ──

const FIRST_EN = ['Alex', 'Jordan', 'Taylor', 'Morgan', 'Casey', 'Riley', 'Avery', 'Quinn', 'Jamie', 'Drew', 'Robin', 'Sam'] as const
const FIRST_FR = ['Camille', 'Dominique', 'Claude', 'Maxime', 'Sacha', 'Andréa', 'Noël', 'Frédérique', 'Gabriel', 'Laurence', 'Émile', 'René'] as const
const LAST_EN = ['Ashford', 'Brookes', 'Calder', 'Dunmore', 'Ellery', 'Fairley', 'Garnet', 'Holloway', 'Ingram', 'Kestrel', 'Lowell', 'Marlow'] as const
const LAST_FR = ['Beaulieu', 'Charbonneau', 'Desrosiers', 'Fontaine', 'Gagnier', 'Lacombe', 'Marchand', 'Ouellet', 'Pelletier', 'Rivard', 'Thibodeau', 'Vachon'] as const
const PROVINCES = ['ON', 'QC', 'BC', 'AB', 'MB', 'SK', 'NS', 'NB', 'NL', 'PE'] as const
const CASE_TYPES = ['contract', 'discipline', 'harassment', 'seniority', 'safety', 'other'] as const
const CASE_STATUSES = ['filed', 'acknowledged', 'investigating', 'settled'] as const
const PRIORITIES = ['low', 'medium', 'medium', 'high', 'urgent'] as const
const CASE_TITLE: Record<SyntheticLanguage, Record<SyntheticCase['type'], string>> = {
  en: {
    contract: 'Synthetic contract interpretation dispute',
    discipline: 'Synthetic disciplinary measure contested',
    harassment: 'Synthetic workplace harassment complaint',
    seniority: 'Synthetic seniority list dispute',
    safety: 'Synthetic health and safety concern',
    other: 'Synthetic workplace matter',
  },
  fr: {
    contract: "Litige synthétique d'interprétation de la convention",
    discipline: 'Mesure disciplinaire synthétique contestée',
    harassment: 'Plainte synthétique de harcèlement au travail',
    seniority: "Litige synthétique sur la liste d'ancienneté",
    safety: 'Préoccupation synthétique de santé et sécurité',
    other: 'Question synthétique en milieu de travail',
  },
}
const OFFICES: ReadonlyArray<Omit<SyntheticOffice, 'holderUserIds'>> = [
  { code: 'president', titleEn: 'President', titleFr: 'Présidence', seats: 1 },
  { code: 'vice_president', titleEn: 'Vice-President', titleFr: 'Vice-présidence', seats: 2 },
  { code: 'secretary_treasurer', titleEn: 'Secretary-Treasurer', titleFr: 'Secrétariat-trésorerie', seats: 1 },
  { code: 'recording_secretary', titleEn: 'Recording Secretary', titleFr: 'Secrétariat de séance', seats: 1 },
  { code: 'trustee', titleEn: 'Trustee', titleFr: 'Syndic', seats: 3 },
]

// ── Generator ────────────────────────────────────────────────────────────────

export function validateProfile(profile: SyntheticProfile): void {
  const integer = (value: number, label: string, min: number) => {
    if (!Number.isInteger(value) || value < min) throw new RangeError(`${label} must be an integer of at least ${min}`)
  }
  integer(profile.branches, 'branches', 1)
  integer(profile.branchCodeWidth, 'branchCodeWidth', 2)
  // Codes are drawn below 10^(width-1), so every one of them carries at least one leading zero; the space must comfortably exceed the count.
  if (10 ** (profile.branchCodeWidth - 1) - 1 < profile.branches * 4) throw new RangeError('branchCodeWidth is too narrow for the branch count')
  for (const [label, t] of [['national', profile.national], ['unrelated', profile.unrelated]] as const) {
    integer(t.members, `${label}.members`, 1)
    integer(t.cases, `${label}.cases`, 0)
    integer(t.bargainingGroups, `${label}.bargainingGroups`, 1)
    integer(t.governanceTerms, `${label}.governanceTerms`, 1)
    if (t.bargainingGroups > t.members) throw new RangeError(`${label}: more bargaining groups than members`)
  }
  if (profile.national.members < profile.branches) throw new RangeError('every branch needs at least one member')
  if (!(profile.frenchShare >= 0 && profile.frenchShare <= 1)) throw new RangeError('frenchShare must be within [0, 1]')
}

/** Normalizes a seed: printable, bounded, so that it can be logged and recorded in audit details. */
export function normalizeSeed(seed: string): string {
  const value = String(seed).trim()
  if (!/^[A-Za-z0-9._:-]{1,64}$/.test(value)) throw new RangeError('seed must be 1-64 characters of letters, digits, . _ : -')
  return value
}

export function buildSyntheticDataset(seedInput: string, profile: SyntheticProfile = NATIONAL_PROFILE): SyntheticDataset {
  validateProfile(profile)
  const seed = normalizeSeed(seedInput)
  const tag = createHash('sha256').update(`${seed}|${profile.name}`).digest('hex').slice(0, 8)
  const random = seededRandom(`${seed}|${profile.name}|${tag}`)
  const id = (key: string) => syntheticUuid(tag, key)
  const language = (): SyntheticLanguage => (random() < profile.frenchShare ? 'fr' : 'en')

  // Structure: affiliated parent → national component → branches.
  const parentId = id('org:affiliated-parent')
  const nationalId = id('org:national-component')
  const organizations: SyntheticOrganization[] = [
    {
      id: parentId, role: 'affiliated_parent', order: 0, name: `Synthetic Affiliated Parent ${tag}`, slug: `syn-${tag}-parent`,
      organizationType: 'union', parentId: null, hierarchyPath: [], hierarchyLevel: 0, externalCode: null, language: 'en', provinceTerritory: 'ON',
    },
    {
      id: nationalId, role: 'national_component', order: 1, name: `Synthetic National Component ${tag}`, slug: `syn-${tag}-national`,
      organizationType: 'region', parentId, hierarchyPath: [parentId], hierarchyLevel: 1, externalCode: null, language: 'en', provinceTerritory: 'ON',
    },
  ]
  // Distinct codes, drawn without replacement from a range that guarantees leading zeros at the configured width.
  const codeSpace = Math.min(10 ** (profile.branchCodeWidth - 1) - 1, profile.branches * 40)
  const codes = new Set<number>()
  while (codes.size < profile.branches) codes.add(1 + Math.floor(random() * codeSpace))
  const branchCodes = [...codes].sort((a, b) => a - b).map((n) => String(n).padStart(profile.branchCodeWidth, '0'))
  branchCodes.forEach((code, i) => {
    const lang = language()
    organizations.push({
      id: id(`org:branch:${code}`), role: 'branch', order: 2 + i,
      name: lang === 'fr' ? `Section synthétique ${code}` : `Synthetic Branch ${code}`,
      slug: `syn-${tag}-branch-${code}`, organizationType: 'local', parentId: nationalId, hierarchyPath: [parentId, nationalId],
      hierarchyLevel: 2, externalCode: code, language: lang, provinceTerritory: pick(random, PROVINCES),
    })
  })
  const branches = organizations.filter((o) => o.role === 'branch')

  const unrelatedId = id('org:unrelated-tenant')
  const unrelatedOrg: SyntheticOrganization = {
    id: unrelatedId, role: 'unrelated_tenant', order: 0, name: `Synthetic Unrelated Union ${tag}`, slug: `syn-${tag}-unrelated`,
    organizationType: 'union', parentId: null, hierarchyPath: [], hierarchyLevel: 0, externalCode: null, language: 'fr', provinceTerritory: 'QC',
  }

  const national = buildTenant({
    key: 'national', tag, random, id, language, governing: organizations[1], memberHolders: branches, organizations, targets: profile.national,
  })
  const unrelated = buildTenant({
    key: 'unrelated', tag, random, id, language, governing: unrelatedOrg, memberHolders: [unrelatedOrg], organizations: [unrelatedOrg],
    targets: profile.unrelated,
  })
  return { source: SYNTHETIC_PROVISIONING_SOURCE, seed, profile, tag, tenants: [national, unrelated] }
}

function buildTenant(args: {
  key: 'national' | 'unrelated'
  tag: string
  random: () => number
  id: (key: string) => string
  language: () => SyntheticLanguage
  governing: SyntheticOrganization
  memberHolders: SyntheticOrganization[]
  organizations: SyntheticOrganization[]
  targets: SyntheticTenantTargets
}): SyntheticTenant {
  const { key, tag, random, id, language, governing, memberHolders, targets } = args

  // Employers and bargaining groups belong to the governing organization.
  const employers: SyntheticEmployer[] = []
  const groupWeights = Array.from({ length: targets.bargainingGroups }, () => 0.5 + random())
  const groupSizes = allocateExactly(targets.members, groupWeights, 1)
  const bargainingGroups: SyntheticBargainingGroup[] = groupSizes.map((memberCount, i) => {
    const n = String(i + 1).padStart(2, '0')
    const employerId = id(`${key}:employer:${n}`)
    employers.push({ id: employerId, organizationId: governing.id, name: `Synthetic Employer ${tag}-${key}-${n}`, employerType: pick(random, ['public', 'federal', 'crown_corporation'] as const) })
    return {
      id: id(`${key}:bargaining-group:${n}`), organizationId: governing.id, employerId, code: `BG-${n}`,
      name: `Synthetic Bargaining Group ${n}`, unitType: pick(random, ['full_time', 'mixed', 'professional'] as const), memberCount,
    }
  })

  // Governance terms: consecutive 36-month terms ending with the one in progress on the fixed reference date.
  const termLengthMonths = 36
  const currentStartYear = 2025
  const governanceTerms: SyntheticGovernanceTerm[] = Array.from({ length: targets.governanceTerms }, (_, i) => {
    const number = i + 1
    const offset = i - (targets.governanceTerms - 1)
    const startYear = currentStartYear + offset * 3
    return {
      id: id(`${key}:governance-term:${number}`), organizationId: governing.id, number,
      name: `Synthetic Executive Term ${number} (${startYear}–${startYear + 2})`,
      status: offset < 0 ? 'concluded' : 'active', startsOn: `${startYear}-01-01`, endsOn: `${startYear + 2}-12-31`,
      termLengthMonths, offices: OFFICES.map((o) => ({ ...o, holderUserIds: [] })),
    }
  })

  // Members over member-holding organizations, and over bargaining groups, both exact.
  const holderWeights = memberHolders.map(() => 0.4 + random() * 1.2)
  const perHolder = allocateExactly(targets.members, holderWeights, 1)
  const groupOfIndex: string[] = []
  bargainingGroups.forEach((g) => { for (let k = 0; k < g.memberCount; k++) groupOfIndex.push(g.id) })
  // Seeded shuffle so a group's members are spread across holders.
  for (let i = groupOfIndex.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[groupOfIndex[i], groupOfIndex[j]] = [groupOfIndex[j], groupOfIndex[i]]
  }

  const members: SyntheticMember[] = []
  const membersByHolder = new Map<string, SyntheticMember[]>()
  let sequence = 0
  memberHolders.forEach((holder, h) => {
    const list: SyntheticMember[] = []
    for (let k = 0; k < perHolder[h]; k++) {
      const seq = String(++sequence).padStart(6, '0')
      const lang = random() < 0.75 ? holder.language : language()
      const first = pick(random, lang === 'fr' ? FIRST_FR : FIRST_EN)
      const last = pick(random, lang === 'fr' ? LAST_FR : LAST_EN)
      const member: SyntheticMember = {
        id: id(`${key}:member:${seq}`), organizationId: holder.id, userId: `${SYNTHETIC_USER_PREFIX}${tag}:${key}:m${seq}`,
        name: `${first} ${last}`, email: `m${seq}.${key}.${tag}@${SYNTHETIC_EMAIL_DOMAIN}`, role: random() < 0.03 ? 'steward' : 'member',
        membershipNumber: `${holder.externalCode ?? key.toUpperCase().slice(0, 3)}-${seq}`, language: lang,
        bargainingGroupId: groupOfIndex[sequence - 1], externalMember: { source: 'synthetic-registry', id: seq.padStart(9, '0') },
      }
      list.push(member)
      members.push(member)
    }
    membersByHolder.set(holder.id, list)
  })

  // Cases over holders in proportion to their membership, exact.
  const casesPerHolder = targets.cases ? allocateExactly(targets.cases, perHolder) : perHolder.map(() => 0)
  const cases: SyntheticCase[] = []
  let caseSeq = 0
  memberHolders.forEach((holder, h) => {
    const pool = membersByHolder.get(holder.id)!
    for (let k = 0; k < casesPerHolder[h]; k++) {
      const seq = String(++caseSeq).padStart(5, '0')
      const grievant = pick(random, pool)
      const type = pick(random, CASE_TYPES)
      const filed = new Date(Date.UTC(2024, 0, 1) + Math.floor(random() * 730) * 86_400_000)
      const lang = grievant.language
      cases.push({
        id: id(`${key}:case:${seq}`), organizationId: holder.id, number: `SYN-${tag}-${key === 'national' ? 'N' : 'U'}${seq}`,
        type, status: pick(random, CASE_STATUSES), priority: pick(random, PRIORITIES), title: CASE_TITLE[lang][type],
        description: lang === 'fr' ? 'Dossier entièrement synthétique, généré pour la qualification.' : 'Entirely synthetic case, generated for qualification.',
        grievantMemberId: grievant.id, filedOn: filed.toISOString().slice(0, 10), language: lang,
      })
    }
  })

  return { key, governingOrganizationId: governing.id, organizations: args.organizations, members, cases, employers, bargainingGroups, governanceTerms }
}

/** A stable summary of a dataset: counts per population and a digest of the whole plan. */
export function summarizeDataset(dataset: SyntheticDataset) {
  const [national, unrelated] = dataset.tenants
  const languages = (items: ReadonlyArray<{ language: SyntheticLanguage }>) => ({
    en: items.filter((i) => i.language === 'en').length,
    fr: items.filter((i) => i.language === 'fr').length,
  })
  return {
    source: dataset.source,
    seed: dataset.seed,
    profile: dataset.profile.name,
    tag: dataset.tag,
    national: {
      nationalComponent: national.organizations.filter((o) => o.role === 'national_component').length,
      affiliatedParent: national.organizations.filter((o) => o.role === 'affiliated_parent').length,
      branches: national.organizations.filter((o) => o.role === 'branch').length,
      members: national.members.length,
      cases: national.cases.length,
      bargainingGroups: national.bargainingGroups.length,
      governanceTerms: national.governanceTerms.length,
      memberLanguages: languages(national.members),
      caseLanguages: languages(national.cases),
    },
    unrelated: {
      tenants: 1,
      members: unrelated.members.length,
      cases: unrelated.cases.length,
      bargainingGroups: unrelated.bargainingGroups.length,
      governanceTerms: unrelated.governanceTerms.length,
    },
    digest: createHash('sha256').update(JSON.stringify(dataset)).digest('hex'),
  }
}
