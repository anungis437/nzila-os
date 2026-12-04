/** TypeScript-erased dependencies cannot carry runtime rows to another reader. */
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { runtimeModuleSpecifiersOf } from '../lib/frontend-census/untyped-reads'
const dependencies = (text: string) => runtimeModuleSpecifiersOf(
  ts.createSourceFile('consumer.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
).map(specifier => specifier.text)

describe('runtime response-reader import provenance', () => {
  it.each([
    `import type { ClaimRow } from './reader'`,
    `import type DefaultReader from './reader'`,
    `import type * as Reader from './reader'`,
    `import { type ClaimRow, type OtherRow } from './reader'`,
    `export type { ClaimRow } from './reader'`,
    `export { type ClaimRow, type OtherRow } from './reader'`,
    `export type * from './reader'`,
    `export type * as Reader from './reader'`,
  ])('does not connect an erased dependency to an unrelated requesting screen: %s', declaration => {
    expect(dependencies(`${declaration}; const response = fetch('/api/unrelated');`)).toEqual([])
  })

  it.each([
    `import { readClaimRow, type ClaimRow } from './reader'`,
    `import DefaultReader, { type ClaimRow } from './reader'`,
    `import * as Reader from './reader'`,
    `import './reader'`,
    `import {} from './reader'`,
    `export { readClaimRow, type ClaimRow } from './reader'`,
    `export * from './reader'`,
    `export * as Reader from './reader'`,
    `export {} from './reader'`,
    // Unmarked specifiers remain conservatively connected: syntax cannot say
    // whether this imported name denotes a value, a type, or both.
    `import { ClaimRow } from './reader'`,
  ])('retains every possible runtime dependency: %s', declaration => {
    expect(dependencies(declaration)).toEqual(['./reader'])
  })

  it('preserves mixed runtime origins while excluding both type-only sibling paths', () => {
    expect(dependencies(`
      import type { ClaimRow } from './table-types';
      import { type ClaimRow as OtherClaimRow } from './member-types';
      import { readClaimRow, type ClaimRow as RuntimeClaimRow } from './reader';
      export { readClaimRow as readRow } from './reader-barrel';
    `)).toEqual(['./reader', './reader-barrel'])
  })
})
