/** Run every owned cleanup/readback in order; one failed attempt must not skip another. */
export interface OwnedFixtureCleanupAction { id: string; run: () => Promise<unknown> }

export class OwnedFixtureCleanupError extends AggregateError {
 readonly code = 'OWNED_FIXTURE_CLEANUP_FAILED'
 readonly failedActionIds: readonly string[]
 constructor(failures: Array<{id: string; error: unknown}>) {
  // Errors stay intact for private diagnosis; the public probe uses only the stable code.
  super(failures.map(failure => failure.error), 'Owned fixture cleanup or preservation failed')
  this.name = 'OwnedFixtureCleanupError'
  this.failedActionIds = failures.map(failure => failure.id)
 }
}

export async function runOwnedFixtureCleanup(actions: readonly OwnedFixtureCleanupAction[]): Promise<void> {
 const failures: Array<{id: string; error: unknown}> = []
 for (const action of actions) {
  try { await action.run() } catch (error) { failures.push({id: action.id, error}) }
 }
 if (failures.length) throw new OwnedFixtureCleanupError(failures)
}
