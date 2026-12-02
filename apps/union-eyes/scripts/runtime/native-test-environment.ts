/** The environment owns each disposable clone, including files with no runnable tests. */
import { builtinEnvironments, type Environment } from 'vitest/runtime'
import { installNativeCloneEnvironment, openNativeCanonicalClone } from './native-canonical-fixture'

const nativeEnvironment: Environment = {
  name: 'ue-native-node',
  viteEnvironment: 'ssr',
  async setup(global, options) {
    const node = await builtinEnvironments.node.setup(global, options)
    const templateUrl = process.env.UE_NATIVE_TEMPLATE_URL
    if (!templateUrl) return node

    let fixture: Awaited<ReturnType<typeof openNativeCanonicalClone>> | undefined
    let restoreEnvironment: (() => void) | undefined
    const teardown = async () => {
      const failures: unknown[] = []
      try {
        if (fixture) {
          const database = new URL(fixture.operatorUrl).pathname.slice(1)
          await fixture.dispose()
          console.info('[ue-native-fixture] released', database)
        }
      } catch (error) { failures.push(error) }
      try { restoreEnvironment?.() } catch (error) { failures.push(error) }
      try { await node.teardown(global) } catch (error) { failures.push(error) }
      if (failures.length) throw new AggregateError(failures, 'Owned native environment cleanup failed')
    }
    try {
      fixture = await openNativeCanonicalClone(templateUrl)
      restoreEnvironment = installNativeCloneEnvironment(fixture)
      console.info('[ue-native-fixture] allocated', new URL(fixture.operatorUrl).pathname.slice(1))
      return { teardown }
    } catch (error) {
      try { await teardown() } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Owned native environment setup and cleanup failed')
      }
      throw error
    }
  },
}

export default nativeEnvironment
