/** Drizzle expands JS arrays inside tagged SQL templates. Ordinary programme
 * strings have no such expansion; every tag/alias is conservatively inspected. */
import ts from 'typescript'
export interface ArrayParameterSite { line: number; text: string }
export function anyInterpolationSites(file: string, text: string): ArrayParameterSite[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: ArrayParameterSite[] = []
  const tagged = (node: ts.Node): boolean => {
    for (let parent = node.parent; parent; parent = parent.parent) if (ts.isTaggedTemplateExpression(parent)) return true
    return false
  }
  const visit = (node: ts.Node): void => {
    if (ts.isTemplateExpression(node) && tagged(node)) {
      let prior = node.head.text
      for (const span of node.templateSpans) {
        if (/\bANY\s*\(\s*$/i.test(prior)) found.push({
          line: source.getLineAndCharacterOfPosition(span.expression.getStart(source)).line + 1,
          text: 'ANY(${'+span.expression.getText(source).replace(/\s+/g, ' ')+'})',
        })
        prior = span.literal.text
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}
