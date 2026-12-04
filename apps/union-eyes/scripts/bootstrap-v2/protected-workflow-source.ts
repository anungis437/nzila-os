/** Capture complete owned server producer folders, including imported immutable JSON assets. */
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as ts from 'typescript'

const directories = [
  'apps/union-eyes/db/auth',
  'apps/union-eyes/lib/authority',
  'apps/union-eyes/lib/health-safety',
  'apps/union-eyes/lib/institution-exit',
  'apps/union-eyes/lib/representation-workflows',
  'apps/union-eyes/lib/procedural-rules',
  'apps/union-eyes/lib/deadline-engine',
  'apps/union-eyes/components/procedure',
  'apps/union-eyes/app/api/arbitrations',
  'apps/union-eyes/lib/external-resource-read',
  'apps/union-eyes/lib/support-access',
  'apps/union-eyes/app/api/institution-exit',
  'apps/union-eyes/app/api/health-safety',
  'apps/union-eyes/app/api/grievances',
  'apps/union-eyes/app/api/admin/member-identity-reviews',
  'apps/union-eyes/app/api/admin/support-access',
] as const

/** Native acceptance has explicit entrypoints and immutable inputs: its child
 * programmes are selected by CLI strings, not by literal import traversal.
 * Keep this exact owner separate from unrelated ue-* facts and test files. */
export const NATIVE_QUALIFICATION_SOURCE_FILES = Object.freeze([
  '.github/workflows/ue-native-postgres.yml',
  'apps/union-eyes/scripts/runtime/native-historical-case-dispatch.ts',
  'apps/union-eyes/scripts/runtime/native-library-historical-dispatch.ts',
  'apps/union-eyes/scripts/runtime/native-test-database-isolation.ts',
  'tooling/scripts/lib/ue-additional-historical-context-v1.mjs',
  'tooling/scripts/lib/ue-additional-historical-definition-v1.json',
  'tooling/scripts/lib/ue-historical-capacity-prefix.mjs',
  'tooling/scripts/lib/ue-historical-library-cohort-v1.json',
  'tooling/scripts/lib/ue-historical-library-native-v1.mjs',
  'tooling/scripts/lib/ue-historical-minimum-installer.mjs',
  'tooling/scripts/lib/ue-historical-module-namespace.mjs',
  'tooling/scripts/lib/ue-historical-native-bindings.mjs',
  'tooling/scripts/lib/ue-historical-native-state.mjs',
  'tooling/scripts/lib/ue-historical-original-case-identities.json',
  'tooling/scripts/lib/ue-historical-profile-programmes/assess-published-declared-relations.mjs',
  'tooling/scripts/lib/ue-historical-profile-programmes/measure-published-declarations.mjs',
  'tooling/scripts/lib/ue-historical-profile-programmes/register-published-source-graph.mjs',
  'tooling/scripts/lib/ue-native-expected-skips.json',
  'tooling/scripts/lib/ue-native-results-contract.mjs',
  'tooling/scripts/prepare-ue-v2-reviewed-forward-baseline.cts',
  'tooling/scripts/provision-ue-native-historical-contexts.mjs',
  'tooling/scripts/ue-native-historical-capacity.mjs',
  'tooling/scripts/ue-native-historical-phases.mjs',
  'tooling/scripts/ue-native-historical-published-source.mjs',
  'tooling/scripts/ue-native-historical-source.mjs',
  'tooling/scripts/ue-runtime-up.mjs',
  'tooling/scripts/write-ue-support-policy-context.ts',
] as const)

/** Existing CHG staging operator/package owner; deliberately separate from native test cohorts. */
export const STAGING_FORWARD_OPERATOR_SOURCE_FILES=Object.freeze([
 'Dockerfile',
 '.github/workflows/ue-v2-staging-deploy.yml',
 '.github/workflows/ue-v2-staging-forward-upgrade.yml',
 'tooling/scripts/prepare-ue-v2-forward-upgrade.cts',
 'tooling/scripts/ue-v2-staging-forward-upgrade.cts',
 'tooling/scripts/run-ue-v2-forward-upgrade-job.py',
 'tooling/docker/ue-v2-forward-upgrade.Dockerfile',
 'tooling/scripts/union-eyes-v2-staging-gate-cli.mjs',
 'tooling/scripts/export-ue-v2-staging-schema.cts',
 'tooling/scripts/ue-v2-forward-upgrade.tsconfig.json',
 'apps/union-eyes/tsconfig.json',
 'packages/config/package.json',
 'packages/config/tsconfig.nextjs.json',
 'packages/config/tsconfig.base.json',
] as const)
export function protectedStagingForwardOperatorSourcePaths(root:string):string[]{
 for(const relative of STAGING_FORWARD_OPERATOR_SOURCE_FILES){let current=root;for(const part of relative.split('/')){current=path.join(current,part);if(!existsSync(current)||lstatSync(current).isSymbolicLink())throw Error('UE_PROTECTED_STAGING_OPERATOR_SOURCE_REQUIRED:'+relative)}if(!lstatSync(current).isFile())throw Error('UE_PROTECTED_STAGING_OPERATOR_SOURCE_REQUIRED:'+relative)}
 return [...STAGING_FORWARD_OPERATOR_SOURCE_FILES]
}

export function protectedNativeQualificationSourcePaths(root: string): string[] {
  const files: string[] = []
  for (const relative of NATIVE_QUALIFICATION_SOURCE_FILES) {
    let current = root
    for (const part of relative.split('/')) {
      current = path.join(current, part)
      if (!existsSync(current)) throw Error('UE_PROTECTED_NATIVE_QUALIFICATION_SOURCE_FILE_REQUIRED:' + relative)
      if (lstatSync(current).isSymbolicLink()) throw Error('UE_PROTECTED_NATIVE_QUALIFICATION_SOURCE_SYMLINK_REFUSED:' + relative)
    }
    if (!lstatSync(current).isFile()) throw Error('UE_PROTECTED_NATIVE_QUALIFICATION_SOURCE_FILE_REQUIRED:' + relative)
    files.push(relative)
  }
  return files
}

/** Follow only literal dependencies of the already selected tooling producers.
 * Other source owners retain their existing registries; this never loads a
 * producer, scans every ue-* module, or observes a database/target. */
export function protectedToolingSourceDependencies(root: string, seeds: readonly string[]): string[] {
  const owner = 'tooling/scripts/'
  const files = new Set<string>(), queue = [...seeds]
  const refuse = (reason: string): never => { throw Error('UE_PROTECTED_WORKFLOW_TOOL_DEPENDENCY_' + reason) }
  const safe = (relative: string) => {
    if (relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..') || path.posix.normalize(relative) !== relative) refuse('NONCANONICAL_PATH:' + relative)
    if (!relative.startsWith(owner) || relative.split('/').some(part => ['__tests__', '__fixtures__'].includes(part)) || /\.(?:test|spec)\./.test(relative)) refuse('SCOPE_OR_TEST_REFUSED:' + relative)
    let current = root
    for (const part of relative.split('/')) {
      current = path.join(current, part)
      if (!existsSync(current)) break
      if (lstatSync(current).isSymbolicLink()) refuse('SYMLINK_REFUSED:' + relative)
    }
  }
  const regular = (relative: string) => {
    safe(relative)
    if (!lstatSync(path.join(root, relative)).isFile() || !/\.(?:[cm]?[jt]sx?|json)$/.test(relative)) refuse('FILE_REQUIRED:' + relative)
  }
  while (queue.length) {
    const file = queue.shift()!
    if (files.has(file)) continue
    regular(file); files.add(file)
    const text = readFileSync(path.join(root, file), 'utf8')
    if (file.endsWith('.json')) { JSON.parse(text); continue }
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true,
      /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : file.endsWith('.jsx') ? ts.ScriptKind.JSX : file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const diagnostics = (source as ts.SourceFile & { readonly parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics
    if (diagnostics.length) refuse('PARSE_REFUSED:' + file)
    const add = (value: ts.Node | undefined, asset = false, typeOnly = false) => {
      if (!value || !(ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) || !value.text.startsWith('.')) return
      const absolute = asset ? fileURLToPath(new URL(value.text, pathToFileURL(path.join(root, file)))) : path.resolve(path.dirname(path.join(root, file)), value.text)
      const lexical = path.relative(root, absolute).replaceAll('\\', '/')
      if (!lexical.startsWith(owner)) return
      safe(lexical)
      if (asset && lstatSync(absolute).isDirectory()) return
      const targets = new Set<string>()
      if (existsSync(absolute) && lstatSync(absolute).isFile()) targets.add(absolute)
      if (!asset) {
        const resolved = ts.resolveModuleName(value.text, path.join(root, file), {
          allowJs: true, resolveJsonModule: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
        }, ts.sys).resolvedModule?.resolvedFileName
        if (resolved) targets.add(resolved)
        const declaration = [...targets].find(target => /\.d\.[cm]?ts$/.test(target))
        if (!typeOnly && declaration && ![...targets].some(target => !/\.d\.[cm]?ts$/.test(target))) {
          const body = declaration.replace(/\.d\.(mts|cts|ts)$/, (_, kind: string) => kind === 'mts' ? '.mjs' : kind === 'cts' ? '.cjs' : '.js')
          if (existsSync(body)) targets.add(body)
          else refuse('DECLARATION_WITHOUT_RUNTIME_BODY:' + file + ':' + value.text)
        }
      }
      if (!targets.size) refuse('UNRESOLVED:' + file + ':' + value.text)
      for (const target of targets) {
        const relative = path.relative(root, target).replaceAll('\\', '/')
        regular(relative); if (!files.has(relative)) queue.push(relative)
      }
    }
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause, bindings = clause?.namedBindings
        add(node.moduleSpecifier, false, source.isDeclarationFile || !!clause?.isTypeOnly || !!bindings && ts.isNamedImports(bindings) && !clause?.name && bindings.elements.length > 0 && bindings.elements.every(entry => entry.isTypeOnly))
      } else if (ts.isExportDeclaration(node)) add(node.moduleSpecifier, false, source.isDeclarationFile || node.isTypeOnly || !!node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every(entry => entry.isTypeOnly))
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal, false, true)
      else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression, false, source.isDeclarationFile || node.isTypeOnly)
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) add(node.arguments[0])
      else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL' && node.arguments?.length === 2 &&
        ts.isPropertyAccessExpression(node.arguments[1]) && node.arguments[1].name.text === 'url' && ts.isMetaProperty(node.arguments[1].expression) &&
        node.arguments[1].expression.keywordToken === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], true)
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return [...files].sort()
}

export function protectedWorkflowSourcePaths(root: string): string[] {
  const files = new Set<string>()
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative + '/' + entry.name
      if (entry.isSymbolicLink()) throw Error('UE_PROTECTED_WORKFLOW_SOURCE_SYMLINK_REFUSED:' + name)
      if (entry.isDirectory()) {
        if (!['__tests__','__fixtures__'].includes(entry.name)) walk(name)
      } else if (entry.isFile() && /\.(?:tsx?|json)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) files.add(name)
    }
  }
  directories.forEach(walk)
  files.add('apps/union-eyes/scripts/bootstrap-v2/protected-workflow-source.ts')
  files.add('apps/union-eyes/scripts/bootstrap-v2/workflow-source-families.ts')
  files.add('apps/union-eyes/backend/auth_core/directory_identity.py')
  files.add('apps/union-eyes/backend/auth_core/external_packet_models.py')
  files.add('apps/union-eyes/db/schema/external-packet-schema.ts')
  files.add('apps/union-eyes/db/migrations-platform/0114_external_packet_purpose.sql')
  files.add('apps/union-eyes/db/migrations-platform/0120_case_disposition_adjudicability.sql')
  files.add('apps/union-eyes/lib/api/crud-factory.ts')
  files.add('apps/union-eyes/components/grievances/grievance-detail-console.tsx')
  for (const entry of readdirSync(path.join(root, 'tooling/scripts/lib'), { withFileTypes: true })) {
    if (/^(?:union-eyes-|ue-v2-|ue-managed-pg16-|ue-observed-forward-)/.test(entry.name) && /\.(?:ts|mjs)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) {
      if (!entry.isFile()) throw Error('UE_PROTECTED_WORKFLOW_TOOL_SOURCE_FILE_REQUIRED:' + entry.name)
      files.add('tooling/scripts/lib/' + entry.name)
    }
  }
  files.add('tooling/scripts/run-union-eyes-drizzle-bootstrap.mjs')
  files.add('tooling/scripts/prove-ue-v2-forward-upgrade.cts')
  files.add('apps/union-eyes/lib/operations/catalog-admission-core.mjs')
  files.add('apps/union-eyes/lib/operations/canonical-catalog-admission.ts')
  files.add('apps/union-eyes/lib/operations/catalog-authority-contract.json')
  for (const file of protectedNativeQualificationSourcePaths(root)) files.add(file)
  for (const file of protectedStagingForwardOperatorSourcePaths(root)) files.add(file)
  for (const file of protectedToolingSourceDependencies(root, [...files].filter(file => file.startsWith('tooling/scripts/') && /\.(?:[cm]?[jt]sx?|json)$/.test(file)))) files.add(file)
  return [...files].sort()
}
