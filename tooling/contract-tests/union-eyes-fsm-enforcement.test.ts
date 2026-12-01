/**
 * Contract Test — Union Eyes FSM Route Enforcement
 *
 * UE-FSM-001:
 *   1. Case PATCH rejects status changes; the dedicated transition route enforces the FSM.
 *   2. Case escalate route must not directly set claim status; it must use FSM helper.
 *   3. Grievance status route must validate transitions through unified lifecycle FSM.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'
import { z } from 'zod'

const ROOT = join(__dirname, '..', '..')

function read(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf-8')
}

/** Evaluate the real source-owned field schema, with enum values read from their real declaration.
 * This proves payload rejection without importing a live application or inventing an actor/session. */
function sourceCaseFieldPatch(source: string): z.ZodType {
  const initializer = (text: string, name: string) => {
    const tree = ts.createSourceFile('source.ts', text, ts.ScriptTarget.Latest, true)
    const bindings: ts.Node[] = []
    const names = (binding: ts.BindingName): string[] => ts.isIdentifier(binding)
      ? [binding.text] : binding.elements.flatMap(element => ts.isBindingElement(element) ? names(element.name) : [])
    const visit = (node: ts.Node) => {
      if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node))
          && names(node.name).includes(name)) bindings.push(node)
      if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isImportSpecifier(node))
          && node.name?.text === name) bindings.push(node)
      ts.forEachChild(node, visit)
    }
    visit(tree)
    const declaration = bindings[0]
    if (bindings.length !== 1 || !declaration || !ts.isVariableDeclaration(declaration)
        || !ts.isIdentifier(declaration.name) || !declaration.initializer
        || !ts.isVariableDeclarationList(declaration.parent)
        || !(declaration.parent.flags & ts.NodeFlags.Const)
        || !ts.isVariableStatement(declaration.parent.parent)
        || declaration.parent.parent.parent !== tree)
      throw new Error(`A unique top-level const source declaration is required: ${name}`)
    return { tree, expression: declaration.initializer }
  }
  const priority = initializer(read('apps/union-eyes/db/schema/claims-schema.ts'), 'claimPriorityEnum')
  if (!ts.isCallExpression(priority.expression) || !ts.isIdentifier(priority.expression.expression)
      || priority.expression.expression.text !== 'pgEnum') throw new Error('Priority must use the declared enum')
  const importsPgEnum = priority.tree.statements.some(statement => ts.isImportDeclaration(statement)
    && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === 'drizzle-orm/pg-core'
    && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings)
    && statement.importClause.namedBindings.elements.some(binding => binding.name.text === 'pgEnum'
      && (binding.propertyName?.text ?? binding.name.text) === 'pgEnum'))
  if (!importsPgEnum) throw new Error('Priority enum must use the actual Drizzle declaration')
  const values = priority.expression.arguments[1]
  if (!values || !ts.isArrayLiteralExpression(values) || !values.elements.every(ts.isStringLiteral))
    throw new Error('Priority enum must declare its source values')
  const patch = initializer(source, 'caseFieldPatch')
  const code = ts.transpileModule(`const schema = ${patch.expression.getText(patch.tree)}; schema;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText
  const schema: unknown = runInNewContext(code, { z, claimPriorityEnum: { enumValues: values.elements.map(v => (v as ts.StringLiteral).text) } }, { timeout: 1000 })
  if (!(schema instanceof z.ZodType)) throw new Error('The actual case field schema must be a Zod type')
  return schema
}

describe('UE-FSM-001: Union Eyes route-level FSM enforcement', () => {
  it('refuses an unused strict schema shadow when the real PATCH schema was weakened', () => {
    const source = read('apps/union-eyes/app/api/cases/[caseId]/route.ts')
    const weakened = source.replace('.strict().refine(', '.passthrough().refine(')
    expect(weakened).not.toBe(source)
    const shadow = "function unused() { const caseFieldPatch = z.object({ description: z.string() }).strict(); }"
    expect(() => sourceCaseFieldPatch(weakened + '\n' + shadow)).toThrow('unique top-level const source declaration')
    expect(() => sourceCaseFieldPatch(source + '\nconst caseFieldPatch = z.object({}).strict();')).toThrow('unique top-level const source declaration')
    const mutable = source.replace('const caseFieldPatch', 'let caseFieldPatch')
    expect(mutable).not.toBe(source)
    expect(() => sourceCaseFieldPatch(mutable + '\ncaseFieldPatch = caseFieldPatch.passthrough();')).toThrow('unique top-level const source declaration')
    for (const shadow of ['function unused(caseFieldPatch: unknown) {}', 'function unused({ caseFieldPatch }: { caseFieldPatch: unknown }) {}'])
      expect(() => sourceCaseFieldPatch(source + '\n' + shadow)).toThrow('unique top-level const source declaration')
  })
  it('cases PATCH rejects status bypass and dedicated transition route validates FSM', () => {
    const src = read('apps/union-eyes/app/api/cases/[caseId]/route.ts')
    const fields = sourceCaseFieldPatch(src)
    expect(fields.safeParse({ description: 'A source-owned case field edit' }).success).toBe(true)
    expect(fields.safeParse({}).success).toBe(false)
    for (const name of ['status', 'assignedTo', 'organizationId', 'metadata', 'deletedAt']) {
      expect(fields.safeParse({ description: 'An otherwise valid edit', [name]: 'forbidden' }).success, name).toBe(false)
    }
    expect(src).toContain('caseFieldPatch.safeParse(parsedBody)')
    expect(src).toContain('if (!fields.success) throw ApiError.badRequest(')
    expect(src).toContain('const updates = { ...fields.data, updatedAt: new Date() }')
    expect(src.indexOf('if (!fields.success)')).toBeLessThan(src.indexOf('.update(claims)'))
    const transition = read('apps/union-eyes/app/api/cases/[caseId]/transition/route.ts')
    // Follow the actual shared validator, rather than requiring each route to
    // duplicate its stored-fact hydration and lifecycle mapping.
    expect(transition).toContain('loadClaimTransitionSource(tx, orgId, claim.claimId)')
    expect(transition).toContain('validateClaimCaseTransition(stored, actor.role, targetStatus, reason)')
    expect(transition).toContain('if (!validation.allowed)')
    const policy = read('apps/union-eyes/lib/workflow/claim-transition-policy.ts')
    const tree = ts.createSourceFile('claim-transition-policy.ts', policy, ts.ScriptTarget.Latest, true)
    const lifecycleImport = tree.statements.find(statement => ts.isImportDeclaration(statement)
      && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === './case-lifecycle')
    expect(lifecycleImport && ts.isImportDeclaration(lifecycleImport)
      && lifecycleImport.importClause?.namedBindings?.getText(tree)).toContain('validateTransition')
    const validator = tree.statements.find(statement => ts.isFunctionDeclaration(statement)
      && statement.name?.text === 'validateClaimCaseTransition')
    expect(validator && ts.isFunctionDeclaration(validator) && validator.body).toBeTruthy()
    const lifecycleCalls: ts.CallExpression[] = []
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
          && node.expression.text === 'validateTransition') lifecycleCalls.push(node)
      ts.forEachChild(node, visit)
    }
    if (!validator) throw new Error('The shared claim validator must exist')
    visit(validator)
    expect(lifecycleCalls).toHaveLength(1)
    expect(lifecycleCalls[0]!.arguments[0]?.getText(tree)).toContain('...claimTransitionFacts(claim, notes)')
    expect(transition.indexOf('if (!validation.allowed)')).toBeLessThan(transition.indexOf('.update(claims)'))
    expect(src).not.toContain("status: 'status'")
  })

  it('cases escalate route uses governed formal continuation and does not directly set claim status', () => {
    const src = read('apps/union-eyes/app/api/cases/[caseId]/escalate/route.ts')
    expect(src).toContain("from '@/lib/cases/formalization'")
    expect(src).toContain('await completePrimaryFormalizationIn(tx, actor, lockedClaim.claimId)')

    // Inspect the actual update expression instead of assuming the resource ID
    // variable's spelling. Escalation now binds writes to the locked canonical
    // claim; a future direct status write must still fail this contract.
    const tree = ts.createSourceFile('escalate.ts', src, ts.ScriptTarget.Latest, true)
    const updates: ts.CallExpression[] = []
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'set') {
        const receiver = node.expression.expression
        if (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression) &&
            receiver.expression.name.text === 'update' && receiver.arguments[0]?.getText(tree) === 'claims') {
          updates.push(node)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(updates).toHaveLength(1)
    const update = updates[0]!
    const values = update.arguments[0]!
    expect(ts.isObjectLiteralExpression(values)).toBe(true)
    if (!ts.isObjectLiteralExpression(values)) throw new Error('Claim update must declare its fields')
    expect(values.properties.every(ts.isPropertyAssignment)).toBe(true)
    const fields = values.properties.map((property) => property.name?.getText(tree).replace(/^['"]|['"]$/g, ''))
    expect(fields).not.toContain('status')
    expect(fields).toContain('resolutionOutcome')
    const formal = read('apps/union-eyes/lib/cases/formalization.ts')
    expect(formal).toContain("loadProcedureParentIn(tx,actor.organizationId,publicCaseId,'claim',true)")
    expect(formal).toContain("if(!parent.governedFormalMirror)throw ApiError.conflict(")
    expect(formal).toContain("['case:read_internal','case:transition','case:draft_action','case:disclose_to_member']")
    expect(formal).toContain('await requireKernelCaseAction(tx,actor,publicCaseId,action)')
    expect(formal).toContain("if(!['draft','filed'].includes(formal.status))throw ApiError.conflict(")
    expect(formal).toContain('await prepareGrievanceWorkflowIn(tx,actor,')
    expect(formal).toContain('if(!prepared.allowed)throw ApiError.conflict(')
    expect(formal).toContain("['resolved','rejected','closed'].includes(original.status)")
    expect(formal).toContain("where(and(eq(claims.id,original.id),eq(claims.organizationId,actor.organizationId)))")
    expect(formal).toContain("await tx.insert(claimUpdates).values({claimId:original.id,updateType:'status_change'")
    expect(formal).toContain("action:'case.transition'")
    expect(formal).toContain("purpose:'governed_formal_referral'")
    expect(formal).toContain('settlementClaimed:false')
    const bridgeStart = src.indexOf('await bindCaseGrievanceMirror(')
    const formalizationStart = src.indexOf('await completePrimaryFormalizationIn(')
    expect(bridgeStart).toBeGreaterThanOrEqual(0)
    expect(formalizationStart).toBeGreaterThan(bridgeStart)
    expect(formalizationStart).toBeGreaterThan(update.getStart(tree))
    const where = update.parent
    expect(ts.isPropertyAccessExpression(where) && where.name.text === 'where').toBe(true)
    const filtered = where.parent
    expect(ts.isCallExpression(filtered)).toBe(true)
    if (!ts.isCallExpression(filtered)) throw new Error('Claim update must be scoped')
    expect(filtered.arguments[0]?.getText(tree)).toContain('eq(claims.claimId, lockedClaim.claimId)')
    expect(filtered.arguments[0]?.getText(tree)).toContain('eq(claims.organizationId, orgId)')
  })

  it('grievance status route validates transitions via unified lifecycle FSM', () => {
    const src = read('apps/union-eyes/app/api/grievances/[id]/status/route.ts')
    expect(src).toContain('validateTransition')
    expect(src).toContain("toLifecycleState('grievance'")
    expect(src).toContain("toLifecycleState('cupe'")
  })
})
