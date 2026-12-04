/** Uses the existing explicitly provisioned native project/database. */
import {afterAll,describe,it,expect} from 'vitest'
import {db} from '@nzila/db'
import {proveNativeCatalogReadTransport} from './catalog-admission-native-check'
describe.skipIf(!process.env.UE_NATIVE_OPERATOR_URL)('actual restricted catalogue transport',()=>{
 afterAll(async()=>{await (db as unknown as {$client:{end(options:{timeout:number}):Promise<void>}}).$client.end({timeout:5})})
 it('matches the complete source-pinned native serial and batched catalogue without leaking the runtime role',async()=>{
  const proof=await proveNativeCatalogReadTransport()
  expect(proof.actualSerialReads).toBe(proof.expectedReads)
  expect(proof.serialEqualsBatch).toBe(true);expect(proof.pooledIdentityRestored).toBe(true);expect(proof.unscopedBusinessReadRefused).toBe(true)
 },120000)
})
