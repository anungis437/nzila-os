import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  createOwnedSyntheticExitTarget,
  verifyOwnedSyntheticDeletion,
  readOwnedSyntheticObservation,
  type OwnedSyntheticObservation,
} from '../owned-deletion-protocol'
const binding = () => ({
  organizationId: randomUUID(),
  userId: 'canonical-test-only',
  requestId: randomUUID(),
})
it('conditionally deletes only its actual owned local object and verifies absence, without a live-target interface', async () => {
  const owner = binding(),
    fixture = await createOwnedSyntheticExitTarget(owner),
    seen: ReturnType<typeof readOwnedSyntheticObservation>[] = []
  try {
    const object = await fixture.createObject(Buffer.from('Owned synthetic bytes only'))
    expect(
      await verifyOwnedSyntheticDeletion(
        fixture.target,
        {
          objectId: object.objectId,
          expectedETag: object.etag,
          deletionOperationId: randomUUID(),
          attempt: 1,
        },
        async (observation) => {
          seen.push(readOwnedSyntheticObservation(observation, owner))
        },
      ),
    ).toBe('verified_absent')
    expect(await fixture.inspect(object.objectId)).toBeNull()
    expect(seen.map((x) => x.outcome)).toEqual(['started', 'verified_absent'])
    expect(seen.every((x) => x.liveTenantDeletion === false)).toBe(true)
    expect(() => readOwnedSyntheticObservation({} as OwnedSyntheticObservation, owner)).toThrow(
      'OWNED_SYNTHETIC_OBSERVATION_REQUIRED',
    )
  } finally {
    await fixture.dispose()
  }
})
it('records a lost provider acknowledgement as uncertain, then verifies exact absence on safe retry', async () => {
  const owner = binding(),
    fixture = await createOwnedSyntheticExitTarget(owner),
    seen: string[] = []
  try {
    const object = await fixture.createObject(Buffer.from('Disposable timeout fixture')),
      input = {
        objectId: object.objectId,
        expectedETag: object.etag,
        deletionOperationId: randomUUID(),
        attempt: 1,
      }
    fixture.loseNextDeleteAcknowledgement()
    const record = async (observation: OwnedSyntheticObservation) => {
      seen.push(readOwnedSyntheticObservation(observation, owner).outcome)
    }
    expect(await verifyOwnedSyntheticDeletion(fixture.target, input, record)).toBe('uncertain')
    expect(await fixture.inspect(object.objectId)).toBeNull()
    expect(
      await verifyOwnedSyntheticDeletion(fixture.target, { ...input, attempt: 2 }, record),
    ).toBe('verified_absent')
    expect(seen).toEqual(['started', 'uncertain', 'started', 'verified_absent'])
  } finally {
    await fixture.dispose()
  }
})
it('refuses an object replacement after its HEAD snapshot through actual If-Match semantics', async () => {
  const owner = binding(),
    fixture = await createOwnedSyntheticExitTarget(owner)
  try {
    const object = await fixture.createObject(Buffer.from('Version1')),
      replacement = Buffer.from('Version2 retained')
    fixture.replaceAfterNextHead(replacement)
    expect(
      await verifyOwnedSyntheticDeletion(
        fixture.target,
        {
          objectId: object.objectId,
          expectedETag: object.etag,
          deletionOperationId: randomUUID(),
          attempt: 1,
        },
        async () => undefined,
      ),
    ).toBe('blocked_etag')
    const retained = await fixture.inspect(object.objectId)
    expect(retained?.bytes).toEqual(replacement)
    expect(retained?.etag).not.toBe(object.etag)
  } finally {
    await fixture.dispose()
  }
})
it('makes no provider mutation before durable intent succeeds and refuses foreign/fake/disposed targets', async () => {
  const owner = binding(),
    fixture = await createOwnedSyntheticExitTarget(owner)
  try {
    const object = await fixture.createObject(Buffer.from('Must remain')),
      input = {
        objectId: object.objectId,
        expectedETag: object.etag,
        deletionOperationId: randomUUID(),
        attempt: 1,
      }
    await expect(
      verifyOwnedSyntheticDeletion(fixture.target, input, async () => {
        throw Error('intent could not commit')
      }),
    ).rejects.toThrow('intent could not commit')
    expect((await fixture.inspect(object.objectId))?.bytes.toString()).toBe('Must remain')
    await expect(
      verifyOwnedSyntheticDeletion(
        fixture.target,
        { ...input, objectId: randomUUID() },
        async () => undefined,
      ),
    ).rejects.toThrow('EXACT_OWNED_DELETE_PLAN_REQUIRED')
    await fixture.dispose()
    await expect(
      verifyOwnedSyntheticDeletion(fixture.target, input, async () => undefined),
    ).rejects.toThrow('OWNED_SYNTHETIC_TARGET_REQUIRED')
  } finally {
    await fixture.dispose()
  }
})
it('binds opaque observations to exact request/actor/org and deterministic retry operation ids', async () => {
  const owner = binding(),
    fixture = await createOwnedSyntheticExitTarget(owner),
    seen: ReturnType<typeof readOwnedSyntheticObservation>[] = []
  try {
    const object = await fixture.createObject(Buffer.from('Owned scope')),
      input = {
        objectId: object.objectId,
        expectedETag: object.etag,
        deletionOperationId: randomUUID(),
        attempt: 1,
      }
    const record = async (observation: OwnedSyntheticObservation) => {
      expect(() =>
        readOwnedSyntheticObservation(observation, { ...owner, userId: 'foreign' }),
      ).toThrow()
      seen.push(readOwnedSyntheticObservation(observation, owner))
    }
    await verifyOwnedSyntheticDeletion(fixture.target, input, record)
    await verifyOwnedSyntheticDeletion(fixture.target, input, record)
    expect(seen[0].operationId).toBe(seen[2].operationId)
    expect(seen[1].operationId).toBe(seen[3].operationId)
  } finally {
    await fixture.dispose()
  }
})
