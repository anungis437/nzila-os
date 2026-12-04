/** Explicit owned empty-PG16 component only. Selected tests refuse missing URL. */
import path from 'node:path'
import {tmpdir} from 'node:os'
import {defineConfig} from 'vitest/config'
import {sharedResolve,sharedSetupFiles} from './vitest.shared'
export default defineConfig({
 root:path.resolve(__dirname),resolve:sharedResolve,
 cacheDir:process.env.UE_CASE_DECISION_COMPONENT_CACHE_DIR??path.join(tmpdir(),'ue-case-decision-native-'+process.pid),
 test:{name:'union-eyes-case-decision-native',setupFiles:sharedSetupFiles,
  include:['db/auth/__tests__/case-decision-concurrency.postgres.test.ts'],
  exclude:['**/node_modules/**','**/.git/**','**/.next/**'],
  testTimeout:180000,hookTimeout:180000,fileParallelism:false},
})
