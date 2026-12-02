/** Close sessions opened by runnable tests; the native environment always owns clone cleanup. */
import { afterAll } from 'vitest'
import { closeNativeCanonicalSessions } from './native-canonical-fixture'

if (process.env.UE_NATIVE_TEMPLATE_URL) afterAll(closeNativeCanonicalSessions)
