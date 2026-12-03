import { describe, expect, it } from 'vitest'
import { DisposableTargetRefusedError } from '../disposable-target'
import { assertTemplateTarget, parseRunnerArguments } from '../national-runner-guard'
import { NATIONAL_PROFILE } from '../synthetic-dataset'

describe('synthetic national runner arguments', () => {
  it('defaults to the national profile and requires a template only to apply', () => {
    expect(parseRunnerArguments(['plan', '--seed', 'qualification-2026'])).toMatchObject({ command: 'plan', profile: NATIONAL_PROFILE, keep: false })
    expect(parseRunnerArguments(['apply', '--seed', 's', '--template-url', 'postgresql://u:p@127.0.0.1:5432/t', '--keep'])).toMatchObject({ command: 'apply', keep: true })
    expect(() => parseRunnerArguments(['apply', '--seed', 's'])).toThrow(/template-url/)
  })

  it('refuses an unknown command, profile or unsafe seed', () => {
    expect(() => parseRunnerArguments(['drop', '--seed', 's'])).toThrow(/usage/)
    expect(() => parseRunnerArguments(['plan'])).toThrow(/seed/)
    expect(() => parseRunnerArguments(['plan', '--seed', 's', '--profile', 'huge'])).toThrow(/profile/)
    expect(() => parseRunnerArguments(['plan', '--seed', "x';--"])).toThrow(RangeError)
  })
})

describe('synthetic national runner template target', () => {
  const ok = 'postgresql://op:secret@127.0.0.1:55462/ue_runtime'
  it('accepts a loopback template', () => {
    expect(() => assertTemplateTarget(ok, {})).not.toThrow()
    expect(() => assertTemplateTarget('postgres://op:secret@localhost:5432/template', {})).not.toThrow()
  })

  it('refuses any remote, managed or non-PostgreSQL target, and production or staging modes', () => {
    for (const url of [
      'postgresql://op:x@ue-staging.postgres.database.azure.com:5432/ue',
      'postgresql://op:x@10.1.2.3:5432/ue',
      'mysql://op:x@127.0.0.1:3306/ue',
      `${ok}?host=db.example.com`,
      'not a url',
    ]) {
      expect(() => assertTemplateTarget(url, {}), url).toThrow(DisposableTargetRefusedError)
    }
    expect(() => assertTemplateTarget(ok, { NODE_ENV: 'production' })).toThrow(/production/)
    expect(() => assertTemplateTarget(ok, { UE_RUNTIME_MODE: 'staging' })).toThrow(/UE_RUNTIME_MODE/)
  })
})
