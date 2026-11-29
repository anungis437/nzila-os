import { describe, expect, it } from 'vitest'
import { DisposableTargetRefusedError, assertDisposableTarget } from '@/lib/provisioning/disposable-target'

const clone = 'ue_native_4242_abc_0123456789ab'
const url = (host: string, db: string) => `postgresql://op:secret@${host}:55432/${db}`
const refused = (fn: () => unknown, reason: RegExp) => {
  expect(fn).toThrow(DisposableTargetRefusedError)
  expect(fn).toThrow(reason)
}

describe('assertDisposableTarget', () => {
  it('accepts an owned loopback native clone that the caller names exactly', () => {
    expect(assertDisposableTarget(url('127.0.0.1', clone), { confirmDatabase: clone, env: {} })).toEqual({ database: clone, host: '127.0.0.1' })
    expect(assertDisposableTarget(url('localhost', clone), { confirmDatabase: clone, env: { NODE_ENV: 'test' } }).database).toBe(clone)
  })

  it('refuses a remote or managed server, whatever the database is called', () => {
    refused(() => assertDisposableTarget(url('ue-staging.postgres.database.azure.com', clone), { confirmDatabase: clone, env: {} }), /loopback/)
    refused(() => assertDisposableTarget(url('10.0.0.5', clone), { confirmDatabase: clone, env: {} }), /loopback/)
    refused(() => assertDisposableTarget(`${url('127.0.0.1', clone)}?host=db.example.com`, { confirmDatabase: clone, env: {} }), /host override/)
  })

  it('refuses a database that is not an owned native clone, including the shared runtime database', () => {
    for (const db of ['ue_runtime', 'postgres', 'union_eyes', 'ue_native_', 'UE_NATIVE_X', 'ue_native_x;drop']) {
      refused(() => assertDisposableTarget(url('127.0.0.1', db), { confirmDatabase: db, env: {} }), /owned native clone/)
    }
  })

  it('refuses without an exact confirmation', () => {
    refused(() => assertDisposableTarget(url('127.0.0.1', clone), { env: {} }), /confirmation/)
    refused(() => assertDisposableTarget(url('127.0.0.1', clone), { confirmDatabase: 'ue_native_other', env: {} }), /confirmation/)
  })

  it('refuses in a production or staging runtime', () => {
    refused(() => assertDisposableTarget(url('127.0.0.1', clone), { confirmDatabase: clone, env: { NODE_ENV: 'production' } }), /production/)
    refused(() => assertDisposableTarget(url('127.0.0.1', clone), { confirmDatabase: clone, env: { UE_RUNTIME_MODE: 'staging' } }), /UE_RUNTIME_MODE/)
    refused(() => assertDisposableTarget(url('127.0.0.1', clone), { confirmDatabase: clone, env: { APP_ENV: 'Production' } }), /APP_ENV/)
  })

  it('refuses a missing or malformed URL and other protocols', () => {
    refused(() => assertDisposableTarget(undefined), /no database URL/)
    refused(() => assertDisposableTarget('not a url'), /not a URL/)
    refused(() => assertDisposableTarget(`mysql://op:x@127.0.0.1/${clone}`, { confirmDatabase: clone, env: {} }), /PostgreSQL/)
  })
})
