/** Close sessions opened by runnable tests; the native environment always owns clone cleanup. */
import { afterAll, expect } from 'vitest'
import { installHistoricalNativeCaseDispatch } from './native-historical-case-dispatch'
import { installLibraryHistoricalNativeCaseDispatch } from './native-library-historical-dispatch'
import { closeNativeCanonicalSessions } from './native-canonical-fixture'

if (process.env.UE_NATIVE_TEMPLATE_URL) afterAll(closeNativeCanonicalSessions)

const restoreHistoricalDispatch = await installHistoricalNativeCaseDispatch(expect.getState().testPath)
afterAll(restoreHistoricalDispatch)

const nativeTestPath=expect.getState().testPath
if(nativeTestPath){const restoreLibraryDispatch=await installLibraryHistoricalNativeCaseDispatch(nativeTestPath);afterAll(restoreLibraryDispatch)}
