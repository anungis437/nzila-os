/** Source-bound named-arbiter census for prospective implicit UNIQUE baseline. */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import type { SourceIndexSemantics } from './current-index-semantics'
import * as ts from 'typescript'
import { parseSql, type ParseNode } from '../lib/sql-census/parse'

export interface CurrentUniqueCallerClosure {
  version: 'UE_CURRENT_UNIQUE_CALLER_CLOSURE/1'
  sources: Array<{ source: string; digest: string; text: string }>
  roots: readonly string[]
}
const issuedClosures = new WeakMap<CurrentUniqueCallerClosure, string>()
const closureFingerprint = (closure: CurrentUniqueCallerClosure) => JSON.stringify({ roots: closure.roots,
  sources: closure.sources.map(({source,digest}) => ({source,digest})) })

export const CURRENT_UNIQUE_CALLER_ROOTS = ['apps/union-eyes/app', 'apps/union-eyes/lib',
  'apps/union-eyes/services', 'apps/union-eyes/actions', 'apps/union-eyes/hooks',
  'apps/union-eyes/backend', 'apps/union-eyes/components', 'packages'] as const

export function collectCurrentUniqueCallerClosure(root: string): CurrentUniqueCallerClosure {
  const sources: CurrentUniqueCallerClosure['sources'] = []
  const excluded = new Set(['node_modules', '.next', 'dist', 'build', '__pycache__',
    'migrations', 'migrations-cache', 'migrations-platform', '__tests__', 'tests', 'test', '.git', '.turbo', '.cache'])
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (excluded.has(entry.name)) continue
      if (entry.isSymbolicLink()) throw new Error(`UE_V2_UNIQUE_CALLER_SYMLINK_SOURCE_UNSUPPORTED:${path.relative(root, path.join(directory, entry.name))}`)
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile() && /\.(?:[cm]?jsx?|tsx?|py|sql)$/.test(entry.name) &&
        !/(?:\.(?:test|spec)\.[^/]+$|^(?:test|tests)(?:_|\.))/.test(entry.name)) {
        const text = readFileSync(file, 'utf8')
        sources.push({ source: path.relative(root, file).replaceAll('\\', '/'),
          digest: createHash('sha256').update(text).digest('hex'), text })
      }
    }
  }
  // Some repositories omit optional runtime roots; all existing roots are bound
  // and their exact list is part of the source contract. No target observations.
  const existing = new Set(readdirSync(path.join(root, 'apps/union-eyes')))
  for (const relative of CURRENT_UNIQUE_CALLER_ROOTS) {
    if (relative === 'packages' || existing.has(relative.split('/').at(-1)!)) walk(path.join(root, relative))
  }
  const closure: CurrentUniqueCallerClosure = { version: 'UE_CURRENT_UNIQUE_CALLER_CLOSURE/1', roots: CURRENT_UNIQUE_CALLER_ROOTS,
    sources: sources.sort((a, b) => a.source.localeCompare(b.source)) }
  issuedClosures.set(closure, closureFingerprint(closure))
  return closure
}

type UniqueDeclaration = { name: string; columns: string[]; nullsNotDistinct?: boolean }
type UniqueModel = { table: string; source: string; sourceDigest: string;
  columns: Array<{ name: string; unique: boolean }> }

interface ProducerReference { source: string; digest: string; kind: 'DRIZZLE_UNIQUE_DECLARATION' | 'SQL_UNIQUE_DECLARATION' | 'SQL_COMMENT_ONLY'; declarations: number }

/** A name used solely to declare a UNIQUE is a producer, not a named SQL arbiter consumer. */
async function producerOnlyReference(source: CurrentUniqueCallerClosure['sources'][number], name: string): Promise<ProducerReference | null> {
  const occurrences: number[] = []
  for (let at = source.text.indexOf(name); at >= 0; at = source.text.indexOf(name, at + name.length)) occurrences.push(at)
  if (!occurrences.length) return null
  if (source.source.endsWith('.sql')) {
    const parsed = await parseSql(source.text)
    if (!parsed.ok) return null
    if (!parsed.statements.length) return { source: source.source, digest: source.digest, kind: 'SQL_COMMENT_ONLY', declarations: 0 }
    let declarations = 0
    const check = (constraint: ParseNode | undefined) => {
      if (constraint?.contype === 'CONSTR_UNIQUE' && constraint.conname === name) declarations++
    }
    for (const statement of parsed.statements) {
      for (const entry of statement.CreateStmt?.tableElts ?? []) {
        check(entry.Constraint)
        for (const column of entry.ColumnDef?.constraints ?? []) check(column.Constraint)
      }
      for (const entry of statement.AlterTableStmt?.cmds ?? [])
        if (entry.AlterTableCmd?.subtype === 'AT_AddConstraint') check(entry.AlterTableCmd.def?.Constraint)
    }
    return declarations === occurrences.length ? { source: source.source, digest: source.digest,
      kind: 'SQL_UNIQUE_DECLARATION', declarations } : null
  }
  if (!/\.(?:[cm]?jsx?|tsx?)$/.test(source.source)) return null
  const tree = ts.createSourceFile(source.source, source.text, ts.ScriptTarget.Latest, true)
  if ((tree as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length) return null
  const aliases = new Set<string>()
  for (const statement of tree.statements) if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) &&
    statement.moduleSpecifier.text === 'drizzle-orm/pg-core' && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings))
    for (const element of statement.importClause.namedBindings.elements)
      if ((element.propertyName ?? element.name).text === 'unique') aliases.add(element.name.text)
  const shadowed = new Set<string>(), spans: Array<{ start: number; end: number }> = []
  const bindings = (node: ts.Node) => {
    if ((ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.name && ts.isIdentifier(node.name) && aliases.has(node.name.text)) shadowed.add(node.name.text)
    ts.forEachChild(node, bindings)
  }
  bindings(tree)
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) && node.text === name) {
      const call = node.parent, access = call?.parent, declaration = access?.parent
      if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && aliases.has(call.expression.text) &&
        !shadowed.has(call.expression.text) && call.arguments.length === 1 && call.arguments[0] === node &&
        ts.isPropertyAccessExpression(access) && access.name.text === 'on' && access.expression === call &&
        ts.isCallExpression(declaration) && declaration.expression === access)
        spans.push({ start: node.getStart(tree), end: node.end })
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return occurrences.every(at => spans.some(span => at >= span.start && at + name.length <= span.end))
    ? { source: source.source, digest: source.digest, kind: 'DRIZZLE_UNIQUE_DECLARATION', declarations: spans.length } : null
}

export async function implicitCurrentUniqueBaseline(model: UniqueModel, declaration: UniqueDeclaration,
  canonical: readonly SourceIndexSemantics[], closure: CurrentUniqueCallerClosure): Promise<{
  disposition: 'RETAIN_DECLARATION' | 'OMIT_REDUNDANT_IMPLICIT_UNIQUE'
  reason: string
  owner?: string
  nonConsumerReferences?: ProducerReference[]
}> {
  const retain = (reason: string) => ({ disposition: 'RETAIN_DECLARATION' as const, reason })
  if (declaration.columns.length !== 1 || declaration.nullsNotDistinct ||
    Object.keys(declaration).some(key => !['name', 'columns', 'nullsNotDistinct'].includes(key)))
    return retain('Not the complete ordinary single-column implicit UNIQUE contract')
  const fields = model.columns.filter(column => column.name === declaration.columns[0])
  if (fields.length !== 1 || !fields[0].unique || !/^[a-f0-9]{64}$/.test(model.sourceDigest))
    return retain('No exact current Django unique=True owner')
  const owner = `${model.table}_${fields[0].name}_key`
  const retained = canonical.filter(index => index.constraintOwned && index.constraintImplicit && index.identity === `public.${owner}` &&
    index.constraintColumns?.length === 1 && index.constraintColumns[0] === fields[0].name)
  if (retained.length !== 1 || Buffer.byteLength(owner) > 63)
    return retain('Exact source-created implicit arbiter is not proved')
  if (!issuedClosures.has(closure) || issuedClosures.get(closure) !== closureFingerprint(closure) ||
    closure.version !== 'UE_CURRENT_UNIQUE_CALLER_CLOSURE/1' ||
    JSON.stringify(closure.roots) !== JSON.stringify(CURRENT_UNIQUE_CALLER_ROOTS) ||
    !closure.sources.length || new Set(closure.sources.map(source => source.source)).size !== closure.sources.length ||
    closure.sources.some(source => !/^[a-f0-9]{64}$/.test(source.digest) ||
      createHash('sha256').update(source.text).digest('hex') !== source.digest))
    throw new Error('UE_V2_UNIQUE_COMPLETE_CALLER_CLOSURE_REQUIRED')
  const nonConsumerReferences: ProducerReference[] = []
  for (const source of closure.sources) {
    const joined = source.text.replace(/\\[nrt]/g, ' ').replace(/['"`]\s*\+\s*['"`]/g, '')
    if (/\bON\s+CONFLICT\s+ON\s+CONSTRAINT\b/i.test(joined))
      return retain(`Named arbiter SQL requires explicit review: ${source.source}`)
    if (source.text.includes(declaration.name)) {
      const producer = await producerOnlyReference(source, declaration.name)
      if (!producer) return retain(`Named contract referenced by ${source.source}`)
      nonConsumerReferences.push(producer)
    }
  }
  return { disposition: 'OMIT_REDUNDANT_IMPLICIT_UNIQUE', owner: retained[0].identity, nonConsumerReferences,
    reason: 'Exact immediate current Django unique=True arbiter remains before callers; complete current caller census contains no named consumer contract. Exact AST-proved declarations or SQL with zero executable statements do not require a second main-app UNIQUE; those sources remain unchanged.' }
}
